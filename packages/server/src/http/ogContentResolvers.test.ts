import {
  type AssetHandler,
  asRevisionId,
  type Clock,
  type EntityPayload,
  type KinloomSiteConfig,
  parseKinloomConfig,
  type StoredEntityRecord,
  type StoredEntityRow,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import {
  loadStoryForOg,
  lookupOgPersonEntity,
  lookupOgPlaceEntity,
  type OgEntityStore,
  resolvePluginOgContentForRoute,
  resolveSafeStoryForOg,
  sanitizeOgBranchValue,
  sanitizeOgEraValue,
  sanitizeOgEvidenceTab,
  sanitizeOgQueryValue,
  sanitizeOgYearValue,
} from './ogContentResolvers.js';
import type { KinloomServerPlugin, ResolvedPluginOgContent } from './pluginLifecycle.js';

const ORIGIN = 'https://archive.example.com';

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
  privacy: { livingCutoffYear: 1920, referenceYear: 2026 },
  branches: [{ id: 'western', label: 'Western Branch', description: 'Western settlers' }],
  migrationEras: [
    { id: 'pioneer', label: 'Pioneer Era', startYear: 1850, endYear: 1900, description: 'Early settlements' },
  ],
});

const CLOCK: Clock = {
  now: () => new Date('2026-12-14T12:00:00Z'),
  nowIso: () => '2026-12-14T12:00:00.000Z',
  currentYear: () => 2026,
};

function makeStoredRow(
  entityType: 'person' | 'place' | 'narrative',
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

function makeNarrativeData(id: string, title: string, overrides: EntityPayload = {}): EntityPayload {
  return {
    id,
    slug: id,
    title,
    summary: 'Historical family story.',
    body_md: 'Archival notes.',
    person_ids: [],
    place_ids: [],
    source_ids: [],
    ...overrides,
  };
}

function makeStoryPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    format: 'scroll',
    id: 'nar-1',
    slug: 'homestead-letters',
    title: 'Homestead Letters',
    summary: 'Letters exchanged in 1898.',
    personId: 'p-deceased',
    citations: [],
    beats: [
      {
        id: 'beat-1',
        key: 'opening',
        title: 'Opening',
        body: 'First letter from Springfield.',
        caption: '1898 correspondence',
        citationIds: [],
      },
    ],
    ...overrides,
  };
}

describe('ogContentResolvers sanitizers and entity lookups', () => {
  it('sanitizes OG query parameters, years, evidence tabs, branches, and eras', () => {
    expect(sanitizeOgQueryValue(null)).toBeUndefined();
    expect(sanitizeOgQueryValue('   \u0000\u001f  ')).toBeUndefined();
    expect(sanitizeOgQueryValue('a'.repeat(129))).toBeUndefined();
    expect(sanitizeOgQueryValue('  ok\u0007value  ')).toBe('okvalue');

    expect(sanitizeOgYearValue(undefined)).toBeUndefined();
    expect(sanitizeOgYearValue('abcd')).toBeUndefined();
    expect(sanitizeOgYearValue('0')).toBeUndefined();
    expect(sanitizeOgYearValue('3000')).toBeUndefined();
    expect(sanitizeOgYearValue('1895')).toBe('1895');

    expect(sanitizeOgEvidenceTab(null)).toBeUndefined();
    expect(sanitizeOgEvidenceTab('unknown-tab')).toBeUndefined();
    expect(sanitizeOgEvidenceTab('sources')).toBe('sources');

    expect(sanitizeOgBranchValue(null, SITE_CONFIG)).toBeUndefined();
    expect(sanitizeOgBranchValue('missing-branch', SITE_CONFIG)).toBeUndefined();
    expect(sanitizeOgBranchValue('western', SITE_CONFIG)).toBe('western');

    expect(sanitizeOgEraValue(null, SITE_CONFIG)).toBeUndefined();
    expect(sanitizeOgEraValue('missing-era', SITE_CONFIG)).toBeUndefined();
    expect(sanitizeOgEraValue('pioneer', SITE_CONFIG)).toBe('pioneer');
  });

  it('looks up person and place entities by ID or slug while filtering deleted records', async () => {
    const deceased = makePersonData('p-1', 'Sidney Jones');
    const place = makePlaceData('pl-1', 'Springfield, Illinois');

    const store: OgEntityStore = {
      async getEntity(type, id) {
        if (type === 'person' && id === 'p-1') return makeStoredRow('person', 'p-1', deceased);
        if (type === 'person' && id === 'p-deleted') {
          return makeStoredRow('person', 'p-deleted', deceased, '2026-12-02T00:00:00Z');
        }
        if (type === 'place' && id === 'pl-1') return makeStoredRow('place', 'pl-1', place);
        if (type === 'place' && id === 'pl-deleted') {
          return makeStoredRow('place', 'pl-deleted', place, '2026-12-02T00:00:00Z');
        }
        return null;
      },
      async getEntityBySlug(type, slugOrId) {
        if (type === 'person' && (slugOrId === 'sidney-jones' || slugOrId === 'p-1')) {
          return makeStoredRow('person', 'p-1', { ...deceased, slug: 'sidney-jones' });
        }
        if (type === 'place' && (slugOrId === 'springfield' || slugOrId === 'pl-1')) {
          return makeStoredRow('place', 'pl-1', { ...place, slug: 'springfield' });
        }
        return null;
      },
    };

    expect((await lookupOgPersonEntity(store, 'p-1'))?.full_name).toBe('Sidney Jones');
    expect((await lookupOgPersonEntity(store, 'sidney-jones'))?.full_name).toBe('Sidney Jones');
    expect(await lookupOgPersonEntity(store, 'p-deleted')).toBeNull();
    expect(await lookupOgPersonEntity({ getEntity: async () => null }, 'missing')).toBeNull();

    expect((await lookupOgPlaceEntity(store, 'pl-1'))?.name).toBe('Springfield, Illinois');
    expect((await lookupOgPlaceEntity(store, 'springfield'))?.name).toBe('Springfield, Illinois');
    expect(await lookupOgPlaceEntity(store, 'pl-deleted')).toBeNull();
    expect(await lookupOgPlaceEntity({ getEntity: async () => null }, 'missing')).toBeNull();
  });

  it('uses a single getEntityBySlug call with slug-before-ID precedence and falls back to getEntity only when omitted', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    const repo = ports.repository;

    await repo.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
      nowIso: CLOCK.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per-shared',
          slug: 'other-slug',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: makePersonData('per-shared', 'Id Owner', { slug: 'other-slug' }),
          summary: 'Seed ID owner',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per-slug-owner',
          slug: 'per-shared',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: makePersonData('per-slug-owner', 'Slug Owner', { slug: 'per-shared' }),
          summary: 'Seed slug owner',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-1',
          slug: 'springfield-il',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: { ...makePlaceData('pl-1', 'Springfield, Illinois'), slug: 'springfield-il' },
          summary: 'Seed place',
        },
      ],
    });

    let getEntityCalls = 0;
    let getEntityBySlugCalls = 0;
    const countedStore: OgEntityStore = {
      getEntity: async (type, id) => {
        getEntityCalls += 1;
        return repo.getEntity(type, id);
      },
      getEntityBySlug: async (type, slugOrId) => {
        getEntityBySlugCalls += 1;
        return repo.getEntityBySlug!(type, slugOrId);
      },
    };

    // Active slug must take precedence over entity_id in exactly 1 query
    const person = await lookupOgPersonEntity(countedStore, 'per-shared');
    expect(person?.id).toBe('per-slug-owner');
    expect(person?.full_name).toBe('Slug Owner');
    expect(getEntityBySlugCalls).toBe(1);
    expect(getEntityCalls).toBe(0);

    // Place canonical slug lookup executes exactly 1 query
    const place = await lookupOgPlaceEntity(countedStore, 'springfield-il');
    expect(place?.id).toBe('pl-1');
    expect(getEntityBySlugCalls).toBe(2);
    expect(getEntityCalls).toBe(0);

    // Store omitting getEntityBySlug falls back to getEntity
    let fallbackGetEntityCalls = 0;
    const fallbackStore: OgEntityStore = {
      getEntity: async (type, id) => {
        fallbackGetEntityCalls += 1;
        return repo.getEntity(type, id);
      },
    };
    expect((await lookupOgPersonEntity(fallbackStore, 'per-shared'))?.id).toBe('per-shared');
    expect(fallbackGetEntityCalls).toBe(1);
  });
});

describe('loadStoryForOg and resolveSafeStoryForOg', () => {
  it('handles missing handlers, invalid slugs, HTTP errors, invalid schemas, and thrown fetches', async () => {
    expect(await loadStoryForOg({ slug: 'valid-slug', origin: ORIGIN })).toBeNull();
    const okHandler: AssetHandler = {
      fetch: async () => new Response(JSON.stringify(makeStoryPayload()), { status: 200 }),
    };
    expect(await loadStoryForOg({ slug: '../escape', assetHandler: okHandler, origin: ORIGIN })).toBeNull();
    expect(
      await loadStoryForOg({
        slug: 'homestead-letters',
        assetHandler: { fetch: async () => new Response('missing', { status: 404 }) },
        origin: ORIGIN,
      })
    ).toBeNull();
    expect(
      await loadStoryForOg({
        slug: 'homestead-letters',
        assetHandler: { fetch: async () => new Response(JSON.stringify({ invalid: true }), { status: 200 }) },
        origin: ORIGIN,
      })
    ).toBeNull();
    expect(
      await loadStoryForOg({
        slug: 'homestead-letters',
        assetHandler: {
          fetch: async () => {
            throw new Error('network failure');
          },
        },
        origin: ORIGIN,
      })
    ).toBeNull();

    const loaded = await loadStoryForOg({
      slug: 'homestead-letters',
      assetHandler: okHandler,
      origin: ORIGIN,
    });
    expect(loaded?.slug).toBe('homestead-letters');
  });

  it('enforces deleted-entity filtering and living-person privacy across narratives, story people, and text', async () => {
    const assetFor = (payload: Record<string, unknown>): AssetHandler => ({
      fetch: async () => new Response(JSON.stringify(payload), { status: 200 }),
    });

    const deceased = makePersonData('p-deceased', 'Sidney Jones');
    const living = makePersonData('p-living', 'Alex Garcia', {
      is_living: true,
      birth_edtf: '1990-06-15',
      death_edtf: '',
    });

    expect(
      await resolveSafeStoryForOg({
        slug: 'missing',
        origin: ORIGIN,
        entityStore: { getEntity: async () => null },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // Deleted narrative by ID -> missing
    expect(
      await resolveSafeStoryForOg({
        slug: 'homestead-letters',
        assetHandler: assetFor(makeStoryPayload()),
        origin: ORIGIN,
        entityStore: {
          getEntity: async (type, id) =>
            type === 'narrative' && id === 'nar-1'
              ? makeStoredRow('narrative', 'nar-1', makeNarrativeData('nar-1', 'T'), '2026-12-02T00:00:00Z')
              : null,
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // Living narrative by ID -> redacted
    expect(
      await resolveSafeStoryForOg({
        slug: 'homestead-letters',
        assetHandler: assetFor(makeStoryPayload()),
        origin: ORIGIN,
        entityStore: {
          getLivingPersonIds: async () => new Set(['p-living']),
          getEntity: async (type, id) =>
            type === 'narrative' && id === 'nar-1'
              ? makeStoredRow(
                  'narrative',
                  'nar-1',
                  makeNarrativeData('nar-1', 'T', { subject_person_id: 'p-living' })
                )
              : null,
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    // Deleted narrative by slug -> missing
    expect(
      await resolveSafeStoryForOg({
        slug: 'homestead-letters',
        assetHandler: assetFor(makeStoryPayload()),
        origin: ORIGIN,
        entityStore: {
          getEntity: async () => null,
          getEntityBySlug: async (type) =>
            type === 'narrative'
              ? makeStoredRow('narrative', 'nar-1', makeNarrativeData('nar-1', 'T'), '2026-12-02T00:00:00Z')
              : null,
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // Living narrative by slug -> redacted
    expect(
      await resolveSafeStoryForOg({
        slug: 'homestead-letters',
        assetHandler: assetFor(makeStoryPayload()),
        origin: ORIGIN,
        entityStore: {
          getLivingPersonIds: async () => new Set(['p-living']),
          getEntity: async () => null,
          getEntityBySlug: async (type) =>
            type === 'narrative'
              ? makeStoredRow(
                  'narrative',
                  'nar-1',
                  makeNarrativeData('nar-1', 'T', { person_ids: ['p-living'] })
                )
              : null,
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'redacted' });

    // Story person deleted by ID or slug -> missing
    expect(
      await resolveSafeStoryForOg({
        slug: 'homestead-letters',
        assetHandler: assetFor(makeStoryPayload()),
        origin: ORIGIN,
        entityStore: {
          getEntity: async (type, id) =>
            type === 'person' && id === 'p-deceased'
              ? makeStoredRow('person', 'p-deceased', deceased, '2026-12-02T00:00:00Z')
              : null,
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    expect(
      await resolveSafeStoryForOg({
        slug: 'homestead-letters',
        assetHandler: assetFor(makeStoryPayload()),
        origin: ORIGIN,
        entityStore: {
          getEntity: async () => null,
          getEntityBySlug: async (type) =>
            type === 'person'
              ? makeStoredRow('person', 'p-deceased', deceased, '2026-12-02T00:00:00Z')
              : null,
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // Story person living via slug -> redacted
    expect(
      await resolveSafeStoryForOg({
        slug: 'homestead-letters',
        assetHandler: assetFor(makeStoryPayload({ personId: 'alex-garcia' })),
        origin: ORIGIN,
        entityStore: {
          getEntity: async () => null,
          getEntityBySlug: async (type) =>
            type === 'person' ? makeStoredRow('person', 'p-living', living) : null,
        },
        siteConfig: SITE_CONFIG,
        referenceYear: 2026,
      })
    ).toEqual({ status: 'redacted' });

    // Living person name appearing in story title -> redacted; in summary -> scrubbed
    const livingStore: OgEntityStore = {
      getLivingPersonIds: async () => new Set(['p-living']),
      getEntity: async (type, id) => {
        if (type === 'person' && id === 'p-deceased') return makeStoredRow('person', 'p-deceased', deceased);
        if (type === 'person' && id === 'p-living') return makeStoredRow('person', 'p-living', living);
        return null;
      },
      getEntitiesBatch: async (keys) => {
        const out = new Map<string, StoredEntityRecord | null>();
        for (const k of keys) {
          out.set(
            `${k.entityType}:${k.entityId}`,
            k.entityId === 'p-living' ? makeStoredRow('person', 'p-living', living) : null
          );
        }
        return out;
      },
    };

    expect(
      await resolveSafeStoryForOg({
        slug: 'homestead-letters',
        assetHandler: assetFor(makeStoryPayload({ title: 'Notes from Alex Garcia' })),
        origin: ORIGIN,
        entityStore: livingStore,
        siteConfig: SITE_CONFIG,
        referenceYear: 2026,
      })
    ).toEqual({ status: 'redacted' });

    const okResult = await resolveSafeStoryForOg({
      slug: 'homestead-letters',
      assetHandler: assetFor(makeStoryPayload({ summary: 'Preserved by Alex Garcia in 2025.' })),
      origin: ORIGIN,
      entityStore: livingStore,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(okResult.status).toBe('ok');
    if (okResult.status === 'ok') {
      expect(okResult.story.summary).not.toContain('Alex Garcia');
      expect(okResult.story.person?.full_name).toBe('Sidney Jones');
    }
  });
});

describe('resolvePluginOgContentForRoute', () => {
  it('isolates plugin failures and applies defense-in-depth living-person redaction', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human' as const,
      },
      nowIso: CLOCK.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-living',
          slug: 'alex-garcia',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: makePersonData('p-living', 'Alex Garcia', {
            slug: 'alex-garcia',
            is_living: true,
            birth_edtf: '1990-06-15',
            death_edtf: '',
          }),
          summary: 'Seed living relative',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-deceased',
          slug: 'sidney-jones',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: makePersonData('p-deceased', 'Sidney Jones', { slug: 'sidney-jones' }),
          summary: 'Seed deceased ancestor',
        },
      ],
    });

    expect(
      await resolvePluginOgContentForRoute({
        kind: 'recipe',
        slug: '',
        plugins: [],
        ports,
        siteConfig: SITE_CONFIG,
        mode: 'public',
        clock: CLOCK,
      })
    ).toBeNull();

    const makePlugin = (
      id: string,
      resolver?: () => Promise<ResolvedPluginOgContent | null>
    ): KinloomServerPlugin => ({
      id,
      name: id,
      version: '1.0.0',
      databaseNamespace: 'recipes',
      ...(resolver ? { resolveOgContent: resolver } : {}),
    });

    // Plugin without resolver + throwing plugin + null plugin -> null
    expect(
      await resolvePluginOgContentForRoute({
        kind: 'recipe',
        slug: 'apple-pie',
        plugins: [
          makePlugin('no-og'),
          makePlugin('throws', async () => {
            throw new Error('plugin boom');
          }),
          makePlugin('null-result', async () => null),
        ],
        ports,
        siteConfig: SITE_CONFIG,
        mode: 'public',
        clock: CLOCK,
      })
    ).toBeNull();

    // Attributed to living person -> redacts attribution and coverMediaKey
    const livingAttributed = await resolvePluginOgContentForRoute({
      kind: 'recipe',
      slug: 'apple-pie',
      plugins: [
        makePlugin('recipes', async () => ({
          kind: 'recipe',
          slug: 'apple-pie',
          title: 'Alex Garcia Apple Pie',
          summary: 'Baked by Alex Garcia every autumn.',
          attributedPersonId: 'p-living',
          attributedPersonName: 'Alex Garcia',
          coverMediaKey: 'media/pie.jpg',
        })),
      ],
      ports,
      siteConfig: SITE_CONFIG,
      mode: 'public',
      clock: CLOCK,
    });
    expect(livingAttributed?.attributedPersonRedacted).toBe(true);
    expect(livingAttributed?.attributedPersonId).toBeNull();
    expect(livingAttributed?.attributedPersonName).toBeNull();
    expect(livingAttributed?.coverMediaKey).toBeNull();
    expect(livingAttributed?.title).not.toContain('Alex Garcia');
    expect(livingAttributed?.summary).not.toContain('Alex Garcia');

    // Attributed to missing person ID -> strips attribution ID/name while keeping safe title
    const missingAttributed = await resolvePluginOgContentForRoute({
      kind: 'recipe',
      slug: 'berry-tart',
      plugins: [
        makePlugin('recipes', async () => ({
          kind: 'recipe',
          slug: 'berry-tart',
          title: 'Berry Tart',
          summary: 'Traditional summer tart.',
          attributedPersonId: 'p-missing',
          attributedPersonName: 'Sidney Jones',
          coverMediaKey: 'media/tart.jpg',
        })),
      ],
      ports,
      siteConfig: SITE_CONFIG,
      mode: 'public',
      clock: CLOCK,
    });
    expect(missingAttributed?.attributedPersonId).toBeNull();
    expect(missingAttributed?.attributedPersonName).toBeNull();
    expect(missingAttributed?.coverMediaKey).toBe('media/tart.jpg');

    // Attributed to deceased person with living name leaked in attributedPersonName
    const leakedAttributionName = await resolvePluginOgContentForRoute({
      kind: 'recipe',
      slug: 'bread',
      plugins: [
        makePlugin('recipes', async () => ({
          kind: 'recipe',
          slug: 'bread',
          title: 'Sourdough Bread',
          summary: null,
          attributedPersonId: 'p-deceased',
          attributedPersonName: 'Alex Garcia',
          coverMediaKey: 'media/bread.jpg',
        })),
      ],
      ports,
      siteConfig: SITE_CONFIG,
      mode: 'public',
      clock: CLOCK,
    });
    expect(leakedAttributionName?.attributedPersonRedacted).toBe(true);
    expect(leakedAttributionName?.attributedPersonName).toBeNull();
    expect(leakedAttributionName?.coverMediaKey).toBeNull();
  });

  it('extracts publishedAt, safe author, and coverMediaCandidates in resolveSafeStoryForOg while redacting living slugs and authors', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
      nowIso: CLOCK.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-deceased',
          slug: 'sidney-jones',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: makePersonData('p-deceased', 'Sidney Jones'),
          summary: 'Seed deceased subject',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-living',
          slug: 'alex-garcia',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: makePersonData('p-living', 'Alex Garcia', {
            is_living: true,
            birth_edtf: '1992-06-15',
            death_edtf: '',
          }),
          summary: 'Seed living relative',
        },
      ],
    });

    const storiesBySlug: Record<string, Record<string, unknown>> = {
      'homestead-letters': makeStoryPayload({
        publishedAt: '2026-03-15',
        author: 'Archive Steward',
        beats: [
          {
            id: 'beat-1',
            key: 'opening',
            title: 'Opening',
            body: 'First letter.',
            caption: 'Cover illustration',
            media: { asset: '/stories/assets/cover.png', alt: 'Homestead cover' },
            citationIds: [],
          },
          {
            id: 'beat-2',
            key: 'duplicate',
            title: 'Duplicate',
            body: 'Second letter.',
            caption: 'Duplicate asset',
            media: { asset: '/stories/assets/cover.png', alt: 'Duplicate' },
            citationIds: [],
          },
          {
            id: 'beat-3',
            key: 'map',
            title: 'Map',
            body: 'Third letter.',
            caption: 'Map scan',
            media: { asset: 'media/harbor-map.jpg', alt: 'Harbor map' },
            citationIds: [],
          },
        ],
      }),
      'living-author-story': makeStoryPayload({
        id: 'nar-living-author',
        slug: 'living-author-story',
        title: 'Harbor Crossing',
        author: 'Alex Garcia',
        publishedAt: '2026-04-01T10:00:00Z',
      }),
      'alex-garcia-memoir': makeStoryPayload({
        id: 'nar-living-slug',
        slug: 'alex-garcia-memoir',
        title: 'Harbor Memoir',
      }),
    };

    const assetHandler: AssetHandler = {
      fetch: async (request) => {
        const pathname = new URL(request.url).pathname;
        const match = pathname.match(/^\/stories\/([^/]+)\.story\.json$/);
        const payload = match?.[1] ? storiesBySlug[match[1]] : undefined;
        if (!payload) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    };

    const okResult = await resolveSafeStoryForOg({
      slug: 'homestead-letters',
      assetHandler,
      origin: ORIGIN,
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(okResult.status).toBe('ok');
    if (okResult.status === 'ok') {
      expect(okResult.story.publishedAt).toBe('2026-03-15');
      expect(okResult.story.author).toBe('Archive Steward');
      expect(okResult.story.coverMediaCandidates).toEqual([
        '/stories/assets/cover.png',
        'media/harbor-map.jpg',
      ]);
    }

    const livingAuthorResult = await resolveSafeStoryForOg({
      slug: 'living-author-story',
      assetHandler,
      origin: ORIGIN,
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(livingAuthorResult.status).toBe('ok');
    if (livingAuthorResult.status === 'ok') {
      expect(livingAuthorResult.story.author).toBeNull();
      expect(livingAuthorResult.story.publishedAt).toBe('2026-04-01T10:00:00Z');
    }

    const livingSlugResult = await resolveSafeStoryForOg({
      slug: 'alex-garcia-memoir',
      assetHandler,
      origin: ORIGIN,
      entityStore: ports.repository,
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(livingSlugResult.status).toBe('redacted');
  });

  it('covers resolveSafeAudioEpisodeForOg across slug/id lookup, deleted/malformed rows, batch vs single person fetch, and living-name redaction', async () => {
    const { resolveSafeAudioEpisodeForOg } = await import('./ogContentResolvers.js');

    const deceased = makePersonData('p-dec', 'Sidney Jones', { slug: 'sidney-jones' });
    const living = makePersonData('p-liv', 'Alex Garcia', {
      slug: 'alex-garcia',
      is_living: true,
      birth_edtf: '1992-01-01',
      death_edtf: '',
    });
    const audioNarrative = {
      id: 'nar_audio_1',
      slug: 'sidney-audio',
      title: 'Sidney Jones Story with Alex Garcia',
      summary: 'Recorded memoir of Sidney Jones and Alex Garcia.',
      kind: 'biography',
      subject_person_id: 'p-dec',
      person_ids: ['p-dec'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      body_md: 'Full story body.',
      extensions: {
        audio: {
          file: '/media/sidney-story.mp3',
          mime_type: 'audio/mpeg',
          size_bytes: 4096,
          duration_seconds: 90,
        },
      },
    };

    // Blank param -> missing
    expect(
      await resolveSafeAudioEpisodeForOg({
        audioParam: '   ',
        entityStore: { getEntity: async () => null },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // Deleted narrative by slug -> missing
    expect(
      await resolveSafeAudioEpisodeForOg({
        audioParam: 'sidney-audio',
        entityStore: {
          getEntity: async () => null,
          getEntityBySlug: async () =>
            makeStoredRow('narrative', 'nar_audio_1', audioNarrative, '2026-01-01T00:00:00Z'),
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // Deleted narrative by id fallback -> missing
    expect(
      await resolveSafeAudioEpisodeForOg({
        audioParam: 'nar_audio_1',
        entityStore: {
          getEntity: async () =>
            makeStoredRow('narrative', 'nar_audio_1', audioNarrative, '2026-01-01T00:00:00Z'),
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // research_note & missing audio meta -> missing
    expect(
      await resolveSafeAudioEpisodeForOg({
        audioParam: 'nar_note',
        entityStore: {
          getEntity: async () =>
            makeStoredRow('narrative', 'nar_note', {
              ...audioNarrative,
              id: 'nar_note',
              kind: 'research_note',
            }),
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });
    expect(
      await resolveSafeAudioEpisodeForOg({
        audioParam: 'nar_no_audio',
        entityStore: {
          getEntity: async () =>
            makeStoredRow('narrative', 'nar_no_audio', {
              ...audioNarrative,
              id: 'nar_no_audio',
              extensions: {},
            }),
        },
        siteConfig: SITE_CONFIG,
      })
    ).toEqual({ status: 'missing' });

    // Living participant in narrative -> redacted
    expect(
      await resolveSafeAudioEpisodeForOg({
        audioParam: 'nar_liv',
        entityStore: {
          getLivingPersonIds: async () => new Set(['p-liv']),
          getEntity: async (type, id) => {
            if (type === 'narrative') {
              return makeStoredRow('narrative', 'nar_liv', {
                ...audioNarrative,
                id: 'nar_liv',
                person_ids: ['p-dec', 'p-liv'],
              });
            }
            if (type === 'person' && id === 'p-dec') return makeStoredRow('person', 'p-dec', deceased);
            if (type === 'person' && id === 'p-liv') return makeStoredRow('person', 'p-liv', living);
            return null;
          },
        },
        siteConfig: SITE_CONFIG,
        referenceYear: 2026,
      })
    ).toEqual({ status: 'redacted' });

    // Missing referenced person -> fail-closed redacted
    expect(
      await resolveSafeAudioEpisodeForOg({
        audioParam: 'nar_missing_person',
        entityStore: {
          getLivingPersonIds: async () => new Set(),
          getEntity: async (type) =>
            type === 'narrative' ? makeStoredRow('narrative', 'nar_missing_person', audioNarrative) : null,
        },
        siteConfig: SITE_CONFIG,
        referenceYear: 2026,
      })
    ).toEqual({ status: 'redacted' });

    // Valid audio episode via getEntityBySlug + getEntitiesBatch with living-name scrubbing & timestamp tParam
    const okBatch = await resolveSafeAudioEpisodeForOg({
      audioParam: 'sidney-audio',
      tParam: '45',
      entityStore: {
        getLivingPersonIds: async () => new Set(['p-liv']),
        getEntity: async () => null,
        getEntityBySlug: async (type) =>
          type === 'narrative' ? makeStoredRow('narrative', 'nar_audio_1', audioNarrative) : null,
        getEntitiesBatch: async (keys) => {
          const out = new Map<string, StoredEntityRecord | null>();
          for (const k of keys) {
            if (k.entityId === 'p-dec') out.set('person:p-dec', makeStoredRow('person', 'p-dec', deceased));
            if (k.entityId === 'p-liv') out.set('person:p-liv', makeStoredRow('person', 'p-liv', living));
          }
          return out;
        },
      },
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(okBatch.status).toBe('ok');
    if (okBatch.status === 'ok') {
      expect(okBatch.episode.startSeconds).toBe(45);
      expect(okBatch.episode.title).not.toContain('Alex Garcia');
      expect(okBatch.episode.description).not.toContain('Alex Garcia');
    }

    // Valid audio episode via fallback getEntity (no getEntitiesBatch, no getLivingPersonIds, zero referenced people)
    const okStandalone = await resolveSafeAudioEpisodeForOg({
      audioParam: 'nar_standalone',
      entityStore: {
        getEntity: async (type) =>
          type === 'narrative'
            ? makeStoredRow('narrative', 'nar_standalone', {
                ...audioNarrative,
                id: 'nar_standalone',
                slug: 'standalone-story',
                kind: 'family_story',
                subject_person_id: undefined,
                person_ids: [],
                title: 'Harbor Crossing',
                summary: 'Pure historical story.',
              })
            : null,
      },
      siteConfig: SITE_CONFIG,
      referenceYear: 2026,
    });
    expect(okStandalone.status).toBe('ok');
  });

  it('covers ogHeadRewrite canonical query building and viewer access classification across all route kinds', async () => {
    const { buildCanonicalQueryString, hasPrivateArchiveViewerAccess, parseOgHtmlRoute } = await import(
      './ogHeadRewrite.js'
    );

    expect(hasPrivateArchiveViewerAccess({ kind: 'anonymous' })).toBe(false);
    expect(
      hasPrivateArchiveViewerAccess({
        kind: 'user',
        email: 'u@example.com',
        display_name: 'Viewer',
        role: 'viewer',
      })
    ).toBe(true);
    expect(
      hasPrivateArchiveViewerAccess({ kind: 'invite_viewer', inviteId: 'inv_1', tokenHash: 'h' } as never)
    ).toBe(true);
    expect(
      hasPrivateArchiveViewerAccess({ kind: 'agent', agentId: 'a1', scope: 'write_batch' } as never)
    ).toBe(true);
    expect(
      hasPrivateArchiveViewerAccess({ kind: 'agent', agentId: 'a2', scope: 'read_backup' } as never)
    ).toBe(true);
    expect(hasPrivateArchiveViewerAccess({ kind: 'agent', agentId: 'a3', scope: 'other' } as never)).toBe(
      false
    );

    expect(buildCanonicalQueryString({ kind: 'kinship', from: 'p1', to: 'p2' }, false)).toBe(
      '?from=p1&to=p2'
    );
    expect(buildCanonicalQueryString({ kind: 'kinship', from: 'p1', to: 'p2' }, true)).toBe('');
    expect(
      buildCanonicalQueryString(
        { kind: 'tree', surface: 'fan', anchor: 'p1', focus: 'p2', branch: 'alder' },
        false
      )
    ).toBe('?surface=fan&anchor=p1&focus=p2&branch=alder');
    expect(
      buildCanonicalQueryString(
        { kind: 'map', person: 'p1', place: 'pl1', era: 'colonial', year: '1880' },
        false
      )
    ).toBe('?person=p1&place=pl1&era=colonial&year=1880');
    expect(buildCanonicalQueryString({ kind: 'time', year: '1880', era: 'colonial' }, false)).toBe(
      '?year=1880&era=colonial'
    );
    expect(
      buildCanonicalQueryString({ kind: 'evidence', read: 'src1', page: 2, item: 'm1', callout: 'c1' }, false)
    ).toBe('?read=src1&page=2&item=m1&callout=c1');
    expect(buildCanonicalQueryString({ kind: 'evidence', tab: 'photos' }, false)).toBe('?tab=photos');
    expect(
      buildCanonicalQueryString(
        { kind: 'person', id: 'sidney-jones', item: 'm1', callout: 'c1', audio: 'nar1', t: 30 },
        false
      )
    ).toBe('?item=m1&callout=c1&audio=nar1&t=30');
    expect(buildCanonicalQueryString({ kind: 'podcast', audio: 'nar1', t: 12 }, false)).toBe(
      '?audio=nar1&t=12'
    );
    expect(
      buildCanonicalQueryString({ kind: 'media', id: 'm1', callout: 'c1' }, false, {
        evidenceTab: 'photos',
      })
    ).toBe('?tab=photos&item=m1&callout=c1');
    expect(buildCanonicalQueryString({ kind: 'books', format: 'epub', volume: 2 }, false)).toBe(
      '?format=epub&volume=2'
    );
    expect(parseOgHtmlRoute('/person/sidney-jones')).toMatchObject({ kind: 'person', id: 'sidney-jones' });
  });

  it('covers ogHeadRewrite HTML head scanning, attribute parsing, existing OG/canonical/RSS/JSON-LD stripping, and URL helpers', async () => {
    const {
      compileHtmlHeadOgRewriter,
      renderRouteOgHeadTags,
      rewriteHtmlHeadWithOgTags,
      toAbsoluteOriginUrl,
    } = await import('./ogHeadRewrite.js');

    expect(toAbsoluteOriginUrl('https://archive.example.org', '/media/a.jpg')).toBe(
      'https://archive.example.org/media/a.jpg'
    );
    expect(toAbsoluteOriginUrl('https://archive.example.org', 'https://cdn.example.org/a.jpg')).toBe(
      'https://cdn.example.org/a.jpg'
    );
    expect(toAbsoluteOriginUrl('https://archive.example.org', 'media/a.jpg')).toBe(
      'https://archive.example.org/media/a.jpg'
    );

    const headBlock = renderRouteOgHeadTags({
      siteName: 'Alder Archive',
      canonicalUrl: 'https://archive.example.org/person/sidney-jones',
      absoluteImageUrl: 'https://archive.example.org/og/person/sidney-jones.png',
      metadata: {
        title: 'Sidney Jones — Alder Archive',
        description: 'Biographical record of Sidney Jones.',
        ogType: 'profile',
        imagePath: '/og/person/sidney-jones.png',
        imageAlt: 'Sidney Jones card',
        redacted: false,
      },
      rssFeed: {
        href: 'https://archive.example.org/api/podcast/feed.xml',
        title: 'Alder Podcast',
      },
      jsonLd: { '@context': 'https://schema.org', '@type': 'Person', name: 'Sidney Jones' },
      prerenderedStaticOg: true,
    });
    expect(headBlock).toContain('rel="canonical"');
    expect(headBlock).toContain('application/rss+xml');
    expect(headBlock).toContain('application/ld+json');

    // Exercises <header> skip before <head>, single/unquoted/boolean attributes, whitespace in </title >,
    // <meta> description/og:/twitter:/prerendered/non-OG, <link> canonical/alternate rss/stylesheet,
    // <script> ld+json/module, and CRLF endings
    const messyHtml = [
      '<!doctype html><html><header>ignore</header><head data-x=1 checked>',
      '  <meta charset="utf-8">',
      '  <title>Old Title</title \t>',
      '  <meta name=description content="old desc">\r',
      "  <meta property='og:title' content='old og'>",
      '  <meta name="twitter:card" content="summary">',
      '  <meta name="kinloom-og-prerendered" content="static">',
      '  <meta name="viewport" content="width=device-width">',
      '  <link rel="canonical" href="https://old.example.org/">',
      '  <link rel="alternate" type="application/rss+xml; charset=utf-8" href="/old.xml">',
      '  <link rel="stylesheet" href="/app.css">',
      '  <script type="application/ld+json; charset=utf-8">{"@type":"WebSite"}</script>',
      '  <script type="module" src="/app.js"></script>',
      '  <meta name="unclosed-quote" content="abc>',
      '</head><body>ok</body></html>',
    ].join('\n');

    const rewritten = rewriteHtmlHeadWithOgTags(messyHtml, headBlock);
    expect(rewritten).toContain('Sidney Jones — Alder Archive');
    expect(rewritten).not.toContain('Old Title');
    expect(rewritten).not.toContain('old desc');
    expect(rewritten).not.toContain('old og');
    expect(rewritten).not.toContain('old.example.org');
    expect(rewritten).not.toContain('/old.xml');
    expect(rewritten).toContain('width=device-width');
    expect(rewritten).toContain('/app.css');
    expect(rewritten).toContain('/app.js');

    // Unclosed <title> and <script> and missing </head> fail gracefully without crashing
    const unclosedHtml = '<head><title>Unclosed<script type="application/ld+json">{"a":1}</head>';
    const rewrittenUnclosed = compileHtmlHeadOgRewriter(unclosedHtml)(headBlock);
    expect(rewrittenUnclosed).toContain('Sidney Jones — Alder Archive');

    const noHead = '<html><body>No head section</body></html>';
    expect(rewriteHtmlHeadWithOgTags(noHead, headBlock)).toBe(noHead);
    const unclosedHead = '<head><title>No close</title><body>oops</body>';
    expect(rewriteHtmlHeadWithOgTags(unclosedHead, headBlock)).toBe(unclosedHead);
  });
});
