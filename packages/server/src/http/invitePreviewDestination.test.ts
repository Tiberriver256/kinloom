import {
  asRevisionId,
  type Clock,
  type EntityPayload,
  type EntityReadStore,
  type EntityType,
  parseKinloomConfig,
  type StoredEntityRecord,
  type StoredEntityRow,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import {
  compileLivingNamePatternFromStore,
  resolveInvitePreviewDestination,
} from './invitePreviewDestination.js';
import type { KinloomServerPlugin } from './pluginLifecycle.js';

const SITE_CONFIG = parseKinloomConfig({
  site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
  privacy: { livingCutoffYear: 1920, referenceYear: 2026 },
});

const CLOCK: Clock = {
  now: () => new Date('2026-12-14T12:00:00Z'),
  nowIso: () => '2026-12-14T12:00:00.000Z',
  currentYear: () => 2026,
};

function makeStored(
  entityType: 'person' | 'place' | 'narrative',
  entityId: string,
  data: EntityPayload,
  deletedAt: string | null = null
): StoredEntityRow {
  return {
    entity_type: entityType,
    entity_id: entityId,
    slug: entityId,
    data,
    current_revision_id: asRevisionId(1),
    has_primary_source: true,
    updated_at: '2026-12-01T00:00:00Z',
    deleted_at: deletedAt,
  };
}

describe('compileLivingNamePatternFromStore', () => {
  it('handles empty sets, malformed/deleted rows in batch and single-fetch fallbacks', async () => {
    const emptyRepo: Pick<EntityReadStore, 'getEntity' | 'getEntitiesBatch' | 'getLivingPersonIds'> = {
      getEntity: async () => null,
      getEntitiesBatch: async () => new Map(),
      getLivingPersonIds: async () => new Set(),
    };
    expect(await compileLivingNamePatternFromStore(emptyRepo, SITE_CONFIG, 2026)).toBeNull();

    const livingData: EntityPayload = {
      id: 'p-living',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      is_living: true,
      birth_edtf: '1992-06-15',
      death_edtf: '',
      lineage_group: 'core',
      alt_names: [],
      sex: 'U',
      portrait_url: null,
    };
    const badData: EntityPayload = { invalid: true };

    // Batch mode: skips deleted and malformed records, compiles valid living names
    const batchRepo: Pick<EntityReadStore, 'getEntity' | 'getEntitiesBatch' | 'getLivingPersonIds'> = {
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['p-deleted', 'p-bad', 'p-living']),
      getEntitiesBatch: async () =>
        new Map<string, StoredEntityRecord | null>([
          ['person:p-deleted', makeStored('person', 'p-deleted', livingData, '2026-12-02T00:00:00Z')],
          ['person:p-bad', makeStored('person', 'p-bad', badData)],
          ['person:p-living', makeStored('person', 'p-living', livingData)],
        ]),
    };
    const batchPattern = await compileLivingNamePatternFromStore(batchRepo, SITE_CONFIG, 2026);
    expect(batchPattern).not.toBeNull();
    expect(batchPattern?.test('Alex Garcia')).toBe(true);

    // Fallback mode without getEntitiesBatch
    const fallbackRepo = {
      getLivingPersonIds: async () => new Set(['p-deleted', 'p-bad', 'p-living']),
      getEntity: async (_type: EntityType, id: string) => {
        if (id === 'p-deleted') return makeStored('person', id, livingData, '2026-12-02T00:00:00Z');
        if (id === 'p-bad') return makeStored('person', id, badData);
        if (id === 'p-living') return makeStored('person', id, livingData);
        return null;
      },
    } as unknown as Pick<EntityReadStore, 'getEntity' | 'getEntitiesBatch' | 'getLivingPersonIds'>;

    const fallbackPattern = await compileLivingNamePatternFromStore(fallbackRepo, SITE_CONFIG, 2026);
    expect(fallbackPattern?.test('Alex Garcia')).toBe(true);

    // All rows malformed/missing -> null
    const allBadRepo = {
      getLivingPersonIds: async () => new Set(['p-bad']),
      getEntity: async () => makeStored('person', 'p-bad', badData),
    } as unknown as Pick<EntityReadStore, 'getEntity' | 'getEntitiesBatch' | 'getLivingPersonIds'>;
    expect(await compileLivingNamePatternFromStore(allBadRepo, SITE_CONFIG, 2026)).toBeNull();
  });

  it('caches compiled RegExp per store and headRevisionId, invalidates on revision advance, and bypasses when headRevisionId <= 0 or unavailable', async () => {
    const livingData: EntityPayload = {
      id: 'p-living',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      is_living: true,
      birth_edtf: '1992-06-15',
      death_edtf: '',
      lineage_group: 'core',
      alt_names: [],
      sex: 'U',
      portrait_url: null,
    };

    let currentHeadRev = 5;
    let batchCalls = 0;
    const cachedRepo = {
      getHeadRevisionId: async () => asRevisionId(currentHeadRev),
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['p-living']),
      getEntitiesBatch: async () => {
        batchCalls += 1;
        return new Map<string, StoredEntityRecord | null>([
          ['person:p-living', makeStored('person', 'p-living', livingData)],
        ]);
      },
    };

    const p1 = await compileLivingNamePatternFromStore(cachedRepo, SITE_CONFIG, 2026);
    const p2 = await compileLivingNamePatternFromStore(cachedRepo, SITE_CONFIG, 2026);
    expect(p1).not.toBeNull();
    expect(p2).toBe(p1);
    expect(batchCalls).toBe(1);

    // Advancing headRevisionId immediately invalidates the cache
    currentHeadRev = 6;
    const p3 = await compileLivingNamePatternFromStore(cachedRepo, SITE_CONFIG, 2026);
    expect(p3).not.toBeNull();
    expect(batchCalls).toBe(2);

    // headRevisionId <= 0 bypasses cache
    currentHeadRev = 0;
    await compileLivingNamePatternFromStore(cachedRepo, SITE_CONFIG, 2026);
    await compileLivingNamePatternFromStore(cachedRepo, SITE_CONFIG, 2026);
    expect(batchCalls).toBe(4);

    // Store without getHeadRevisionId bypasses cache
    let noRevBatchCalls = 0;
    const noRevRepo = {
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['p-living']),
      getEntitiesBatch: async () => {
        noRevBatchCalls += 1;
        return new Map<string, StoredEntityRecord | null>([
          ['person:p-living', makeStored('person', 'p-living', livingData)],
        ]);
      },
    };
    await compileLivingNamePatternFromStore(noRevRepo, SITE_CONFIG, 2026);
    await compileLivingNamePatternFromStore(noRevRepo, SITE_CONFIG, 2026);
    expect(noRevBatchCalls).toBe(2);
  });
});

describe('resolveInvitePreviewDestination', () => {
  it('resolves safe destinations and fails closed for living people, bad paths, and plugin errors', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    const repo = ports.repository;

    await repo.commitAtomicMutations({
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
          entity_id: 'p-deceased',
          slug: 'sidney-jones',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-deceased',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            is_living: false,
            birth_edtf: '1875-03-10',
            death_edtf: '1945-08-22',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed deceased ancestor',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-living',
          slug: 'alex-garcia',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-living',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            is_living: true,
            birth_edtf: '1992-06-15',
            death_edtf: '',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed living relative',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-1',
          slug: 'springfield',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-1',
            slug: 'springfield',
            name: 'Springfield',
            full_name: 'Springfield, Illinois',
            place_type: 'town',
            parent_id: null,
            lat: 39.7817,
            lng: -89.6501,
          },
          summary: 'Seed ancestral place',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-living-name',
          slug: 'alex-garcia-house',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-living-name',
            slug: 'alex-garcia-house',
            name: 'Alex Garcia House',
            full_name: 'Alex Garcia House',
            place_type: 'homestead',
            parent_id: null,
            lat: 39.7817,
            lng: -89.6501,
          },
          summary: 'Seed place naming living relative',
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar-ok',
          slug: 'river-crossing',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar-ok',
            slug: 'river-crossing',
            title: 'The River Crossing',
            summary: '1884 journal entry.',
            body_md: 'Details.',
            person_ids: ['p-deceased'],
            place_ids: [],
            source_ids: [],
          },
          summary: 'Seed safe narrative',
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar-living-subject',
          slug: 'living-story',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar-living-subject',
            slug: 'living-story',
            title: 'Recent Gathering',
            summary: 'Recent notes.',
            body_md: 'Details.',
            subject_person_id: 'p-living',
            person_ids: ['p-living'],
            place_ids: [],
            source_ids: [],
          },
          summary: 'Seed living narrative',
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar-living-title',
          slug: 'named-story',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar-living-title',
            slug: 'named-story',
            title: 'Letters from Alex Garcia',
            summary: 'Notes.',
            body_md: 'Details.',
            person_ids: ['p-deceased'],
            place_ids: [],
            source_ids: [],
          },
          summary: 'Seed narrative naming living relative',
        },
      ],
    });

    const baseArgs = {
      repository: repo,
      clock: CLOCK,
      siteConfig: SITE_CONFIG,
      plugins: [] as readonly KinloomServerPlugin[],
      ports,
    };

    // Root, empty, unknown routes, and malformed URI encoding
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '' })).toBeNull();
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/' })).toBeNull();
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/unknown/route' })).toBeNull();
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/person/%E0%A4%A' })).toBeNull();
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/story/%E0%A4%A' })).toBeNull();
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/%E0%A4%A' })).toBeNull();
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/recipes/%E0%A4%A' })).toBeNull();

    // Person routes
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/person/sidney-jones' })).toEqual({
      kind: 'person',
      title: 'Sidney Jones',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/person/alex-garcia' })
    ).toBeNull();
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/person/missing' })).toBeNull();

    // Story routes
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/stories/river-crossing' })
    ).toEqual({
      kind: 'story',
      title: 'The River Crossing',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/story/living-story' })
    ).toBeNull();
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/story/named-story' })).toBeNull();
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/story/missing' })).toBeNull();

    // Place routes
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/springfield' })).toEqual({
      kind: 'place',
      title: 'Springfield, Illinois',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/alex-garcia-house' })
    ).toBeNull();
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/missing' })).toBeNull();

    // Books route across familyName formats
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/books' })).toEqual({
      kind: 'book',
      title: 'Alder Family Book',
    });
    const familySuffixConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder Family', gedcomSourceName: 'ALDER_TEST' },
    });
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        siteConfig: familySuffixConfig,
        nextPath: '/books',
      })
    ).toEqual({ kind: 'book', title: 'Alder Family Book' });
    const blankFamilyConfig = {
      ...SITE_CONFIG,
      site: { ...SITE_CONFIG.site, familyName: '   ' },
    };
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        siteConfig: blankFamilyConfig,
        nextPath: '/books',
      })
    ).toEqual({ kind: 'book', title: 'Family Book' });

    // Recipes plugin routes: throwing, redacted, living name in title, and safe recipe
    const throwingPlugin: KinloomServerPlugin = {
      id: 'throws',
      name: 'Throws',
      version: '1.0.0',
      resolveOgContent: async () => {
        throw new Error('boom');
      },
    };
    const redactedPlugin: KinloomServerPlugin = {
      id: 'redacted',
      name: 'Redacted',
      version: '1.0.0',
      resolveOgContent: async () => ({
        kind: 'recipe',
        slug: 'pie',
        title: 'Secret Pie',
        attributedPersonRedacted: true,
      }),
    };
    const livingTitlePlugin: KinloomServerPlugin = {
      id: 'living-title',
      name: 'Living Title',
      version: '1.0.0',
      resolveOgContent: async () => ({
        kind: 'recipe',
        slug: 'pie',
        title: 'Alex Garcia Pie',
      }),
    };
    const safePlugin: KinloomServerPlugin = {
      id: 'safe',
      name: 'Safe',
      version: '1.0.0',
      databaseNamespace: 'recipes',
      resolveOgContent: async () => ({
        kind: 'recipe',
        slug: 'oat-bread',
        title: 'Oatmeal Bread',
      }),
    };

    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        plugins: [throwingPlugin, redactedPlugin],
        nextPath: '/recipes/pie',
      })
    ).toBeNull();
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        plugins: [livingTitlePlugin],
        nextPath: '/recipes/pie',
      })
    ).toBeNull();
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        plugins: [throwingPlugin, safePlugin],
        nextPath: '/recipes/oat-bread',
      })
    ).toEqual({ kind: 'recipe', title: 'Oatmeal Bread' });
  });

  it('uses single slug-first queries for /person, /place, /story and avoids duplicate privacy queries on /recipes', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    const repo = ports.repository;

    await repo.commitAtomicMutations({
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
          entity_id: 'p-deceased',
          slug: 'sidney-jones',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-deceased',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            is_living: false,
            birth_edtf: '1875-03-10',
            death_edtf: '1945-08-22',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed deceased ancestor',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-living',
          slug: 'alex-garcia',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-living',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            is_living: true,
            birth_edtf: '1992-06-15',
            death_edtf: '',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed living relative',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-1',
          slug: 'springfield',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-1',
            slug: 'springfield',
            name: 'Springfield',
            full_name: 'Springfield, Illinois',
            place_type: 'town',
            parent_id: null,
            lat: 39.7817,
            lng: -89.6501,
          },
          summary: 'Seed place',
        },
      ],
    });

    let getEntityCalls = 0;
    let getEntityBySlugCalls = 0;
    let getLivingCalls = 0;
    let getEntitiesBatchCalls = 0;
    const countedRepo = {
      getHeadRevisionId: () => repo.getHeadRevisionId(),
      getEntity: async (...args: Parameters<typeof repo.getEntity>) => {
        getEntityCalls += 1;
        return repo.getEntity(...args);
      },
      getEntityBySlug: async (...args: Parameters<NonNullable<typeof repo.getEntityBySlug>>) => {
        getEntityBySlugCalls += 1;
        return repo.getEntityBySlug ? repo.getEntityBySlug(...args) : null;
      },
      getLivingPersonIds: async (...args: Parameters<typeof repo.getLivingPersonIds>) => {
        getLivingCalls += 1;
        return repo.getLivingPersonIds(...args);
      },
      getEntitiesBatch: async (...args: Parameters<NonNullable<typeof repo.getEntitiesBatch>>) => {
        getEntitiesBatchCalls += 1;
        return repo.getEntitiesBatch ? repo.getEntitiesBatch(...args) : new Map();
      },
      loadActiveSnapshot: () => repo.loadActiveSnapshot(),
      loadActiveEntitiesByTypes: (...args: Parameters<NonNullable<typeof repo.loadActiveEntitiesByTypes>>) =>
        repo.loadActiveEntitiesByTypes ? repo.loadActiveEntitiesByTypes(...args) : repo.loadActiveSnapshot(),
    };

    const baseArgs = {
      repository: countedRepo,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
      plugins: [] as readonly KinloomServerPlugin[],
      ports,
    };

    // /person/:slug -> 1 getEntityBySlug, 0 getEntity
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/person/sidney-jones' })).toEqual({
      kind: 'person',
      title: 'Sidney Jones',
    });
    expect(getEntityBySlugCalls).toBe(1);
    expect(getEntityCalls).toBe(0);

    // /place/:slug -> 1 getEntityBySlug, 0 getEntity, 1 getEntitiesBatch (cold living pattern compile)
    getEntityCalls = 0;
    getEntityBySlugCalls = 0;
    getEntitiesBatchCalls = 0;
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/springfield' })).toEqual({
      kind: 'place',
      title: 'Springfield, Illinois',
    });
    expect(getEntityBySlugCalls).toBe(1);
    expect(getEntityCalls).toBe(0);
    expect(getEntitiesBatchCalls).toBe(1);

    // /recipes/:slug -> plugin receives precomputed livingPersonIds + cached livingNamePattern (1 getLivingPersonIds, 0 getEntitiesBatch)
    getLivingCalls = 0;
    getEntitiesBatchCalls = 0;
    let receivedLivingIds: ReadonlySet<string> | undefined;
    let receivedLivingPattern: RegExp | null | undefined;
    const inspectingPlugin: KinloomServerPlugin = {
      id: 'inspecting-recipes',
      name: 'Inspecting Recipes',
      version: '1.0.0',
      resolveOgContent: async (ctx) => {
        receivedLivingIds = ctx.livingPersonIds;
        receivedLivingPattern = ctx.livingNamePattern;
        return {
          kind: 'recipe',
          slug: 'oat-bread',
          title: 'Oatmeal Bread',
        };
      },
    };
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        plugins: [inspectingPlugin],
        nextPath: '/recipes/oat-bread',
      })
    ).toEqual({ kind: 'recipe', title: 'Oatmeal Bread' });
    expect(receivedLivingIds?.has('p-living')).toBe(true);
    expect(receivedLivingPattern).toBeInstanceOf(RegExp);
    expect(getLivingCalls).toBe(1);
    expect(getEntitiesBatchCalls).toBe(0);
  });

  it('resolves compiled specialty stories without a narrative record via assetHandler while failing closed on living or soft-deleted stories', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    const repo = ports.repository;

    await repo.commitAtomicMutations({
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
          entity_id: 'p-deceased',
          slug: 'sidney-jones',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-deceased',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            is_living: false,
            birth_edtf: '1875-03-10',
            death_edtf: '1945-08-22',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed deceased ancestor',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-living',
          slug: 'alex-garcia',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-living',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            is_living: true,
            birth_edtf: '1992-06-15',
            death_edtf: '',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed living relative',
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'story-deleted',
          slug: 'deleted-specialty-story',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'story-deleted',
            slug: 'deleted-specialty-story',
            title: 'Deleted Specialty Story',
            summary: 'Will be soft-deleted.',
            body_md: 'Notes.',
            person_ids: ['p-deceased'],
            place_ids: [],
            source_ids: [],
          },
          summary: 'Seed narrative to delete',
        },
      ],
    });

    const deletedNar = await repo.getEntity('narrative', 'story-deleted');
    await repo.commitAtomicMutations({
      batch_id: null,
      author: {
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human' as const,
      },
      nowIso: CLOCK.nowIso(),
      operations: [
        {
          action: 'delete',
          entity_type: 'narrative',
          entity_id: 'story-deleted',
          slug: 'deleted-specialty-story',
          expected_parent_revision_id: deletedNar?.current_revision_id ?? null,
          has_primary_source: false,
          before_json: deletedNar ? storedRecordToEntityPayload(deletedNar) : null,
          after_json: deletedNar ? storedRecordToEntityPayload(deletedNar) : null,
          summary: 'Soft-delete narrative',
        },
      ],
    });

    const compiledStories: Record<string, Record<string, unknown>> = {
      'prairie-crossing': {
        schemaVersion: 1,
        format: 'scroll',
        id: 'story-prairie-crossing',
        slug: 'prairie-crossing',
        personId: 'p-deceased',
        title: 'Prairie Crossing',
        summary: 'A compiled specialty story with no narrative entity.',
        citations: [],
        beats: [
          {
            id: 'b1',
            key: 'b1',
            title: 'Departure',
            body: 'Heading west in 1882.',
            caption: '1882 departure',
            citationIds: [],
          },
        ],
      },
      'living-subject-story': {
        schemaVersion: 1,
        format: 'scroll',
        id: 'story-living-subject',
        slug: 'living-subject-story',
        personId: 'p-living',
        title: 'Modern Travels',
        summary: 'About a living relative.',
        citations: [],
        beats: [
          {
            id: 'b1',
            key: 'b1',
            title: 'Start',
            body: 'Modern chapter.',
            caption: 'Modern',
            citationIds: [],
          },
        ],
      },
      'deleted-specialty-story': {
        schemaVersion: 1,
        format: 'scroll',
        id: 'story-deleted',
        slug: 'deleted-specialty-story',
        personId: 'p-deceased',
        title: 'Deleted Specialty Story',
        summary: 'Matches a soft-deleted narrative.',
        citations: [],
        beats: [
          {
            id: 'b1',
            key: 'b1',
            title: 'Start',
            body: 'Deleted chapter.',
            caption: 'Deleted',
            citationIds: [],
          },
        ],
      },
    };

    const assetHandler = {
      fetch: async (request: Request): Promise<Response> => {
        const pathname = new URL(request.url).pathname;
        const match = pathname.match(/^\/stories\/([^/]+)\.story\.json$/);
        const payload = match?.[1] ? compiledStories[match[1]] : undefined;
        if (!payload) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    };

    const baseArgs = {
      repository: repo,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
      plugins: [] as readonly KinloomServerPlugin[],
      ports,
      assetHandler,
    };

    // Compiled specialty story without a narrative record resolves via assetHandler
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/stories/prairie-crossing' })
    ).toEqual({
      kind: 'story',
      title: 'Prairie Crossing',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/story/prairie-crossing' })
    ).toEqual({
      kind: 'story',
      title: 'Prairie Crossing',
    });

    // Living-subject compiled story returns null
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/stories/living-subject-story' })
    ).toBeNull();

    // Soft-deleted story returns null
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/stories/deleted-specialty-story' })
    ).toBeNull();

    // Missing story returns null
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/stories/nonexistent-story' })
    ).toBeNull();
  });

  it('resolves all 15 OG route kinds including reading documents, tree, map, kinship, time, podcast, direct media, index routes, and book editions while failing closed on living records', async () => {
    const configWithBranchesAndEras = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
      privacy: { livingCutoffYear: 1920, referenceYear: 2026 },
      branches: [{ id: 'core', label: 'Core', color: '#884e00' }],
      migrationEras: [{ id: 'pioneer', label: 'Pioneer Era', startYear: 1850, endYear: 1900 }],
    });
    const ports = createInMemoryServerPorts(configWithBranchesAndEras);
    const repo = ports.repository;

    await repo.commitAtomicMutations({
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
          entity_id: 'p-sidney',
          slug: 'sidney-jones',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-sidney',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            is_living: false,
            birth_edtf: '1875-03-10',
            death_edtf: '1945-08-22',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed deceased Sidney Jones',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-clara',
          slug: 'clara-alder',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-clara',
            slug: 'clara-alder',
            full_name: 'Clara Alder',
            given_name: 'Clara',
            surname: 'Alder',
            is_living: false,
            birth_edtf: '1880-04-01',
            death_edtf: '1952-11-12',
            lineage_group: 'core',
            alt_names: [],
            sex: 'F',
            portrait_url: null,
          },
          summary: 'Seed deceased Clara Alder',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-living',
          slug: 'alex-garcia',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-living',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            is_living: true,
            birth_edtf: '1992-06-15',
            death_edtf: '',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed living Alex Garcia',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-springfield',
          slug: 'springfield',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-springfield',
            slug: 'springfield',
            name: 'Springfield',
            full_name: 'Springfield, Illinois',
            place_type: 'town',
            parent_id: null,
            lat: 39.7817,
            lng: -89.6501,
          },
          summary: 'Seed ancestral place',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-living-house',
          slug: 'alex-garcia-house',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-living-house',
            slug: 'alex-garcia-house',
            name: 'Alex Garcia House',
            full_name: 'Alex Garcia House',
            place_type: 'homestead',
            parent_id: null,
            lat: 39.7817,
            lng: -89.6501,
          },
          summary: 'Seed place naming living person',
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'm-harbor-letter',
          slug: 'm-harbor-letter',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'm-harbor-letter',
            file: '/media/m-harbor-letter.jpg',
            kind: 'document_scan',
            caption: 'Letter from Portland Harbor',
            date_edtf: '1892-05-03',
            person_id: 'p-clara',
            person_slug: 'clara-alder',
            person_name: 'Clara Alder',
          },
          summary: 'Seed deceased media artifact',
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'm-living-photo',
          slug: 'm-living-photo',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'm-living-photo',
            file: '/media/m-living-photo.jpg',
            kind: 'family_photo',
            caption: 'Summer Reunion',
            date_edtf: '2024-07-04',
            person_id: 'p-living',
            person_slug: 'alex-garcia',
            person_name: 'Alex Garcia',
          },
          summary: 'Seed living media artifact',
        },
      ],
    });

    const readingsPayload = {
      version: 1,
      documents: {
        'census-1910': {
          source_id: 'census-1910',
          title: '1910 Federal Census',
          author: 'U.S. Census Bureau',
          provenance: 'Sangamon County, Illinois',
          pages: [
            { page: 1, label: 'Page 1', file: 'page-1.txt', text: 'Header sheet.' },
            { page: 2, label: 'Page 2', file: 'page-2.txt', text: 'Household roster.' },
            { page: 3, label: 'Page 3', file: 'page-3.txt', text: 'Continuation sheet.' },
            { page: 4, label: 'Page 4', file: 'page-4.txt', text: 'Sidney Jones, age 35, carpenter.' },
          ],
        },
        'living-journal': {
          source_id: 'living-journal',
          title: 'Notes from Alex Garcia',
          author: 'Alex Garcia',
          provenance: 'Private',
          pages: [{ page: 1, label: 'Page 1', file: 'page-1.txt', text: 'Modern family notes.' }],
        },
      },
      event_page_map: {},
    };

    const assetHandler = {
      fetch: async (request: Request): Promise<Response> => {
        if (new URL(request.url).pathname === '/data/readings.json') {
          return new Response(JSON.stringify(readingsPayload), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    };

    const baseArgs = {
      repository: repo,
      clock: CLOCK,
      siteConfig: configWithBranchesAndEras,
      plugins: [] as readonly KinloomServerPlugin[],
      ports,
      assetHandler,
    };

    // Reading document & evidence tabs
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/evidence?read=census-1910&page=4' })
    ).toEqual({
      kind: 'evidence',
      title: '1910 Federal Census — Page 4',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/evidence?read=living-journal&page=1' })
    ).toBeNull();
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/evidence' })).toEqual({
      kind: 'evidence',
      title: 'Evidence Registry',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/evidence?tab=sources' })).toEqual(
      {
        kind: 'evidence',
        title: 'Evidence Registry — Sources',
      }
    );

    // Tree routes + living focus redaction
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/tree' })).toEqual({
      kind: 'tree',
      title: 'Family Tree',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/tree?focus=sidney-jones' })
    ).toEqual({
      kind: 'tree',
      title: 'Sidney Jones — Family Tree',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/tree?branch=core' })).toEqual({
      kind: 'tree',
      title: 'Core Branch — Family Tree',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/tree?focus=alex-garcia' })
    ).toBeNull();

    // Map routes + living person/place redaction
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/map' })).toEqual({
      kind: 'map',
      title: 'Migration Map',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/map?person=sidney-jones' })
    ).toEqual({
      kind: 'map',
      title: 'Sidney Jones — Migration Map',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/map?place=springfield' })
    ).toEqual({
      kind: 'map',
      title: 'Springfield, Illinois — Migration Map',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/map?year=1880' })).toEqual({
      kind: 'map',
      title: 'Migration Map (1880)',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/map?person=alex-garcia' })
    ).toBeNull();
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/map?place=alex-garcia-house' })
    ).toBeNull();

    // Kinship routes + living pair redaction
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/kinship' })).toEqual({
      kind: 'kinship',
      title: 'Kinship Finder',
    });
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        nextPath: '/kinship?from=sidney-jones&to=clara-alder',
      })
    ).toEqual({
      kind: 'kinship',
      title: 'Sidney Jones & Clara Alder — Kinship',
    });
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        nextPath: '/kinship?from=sidney-jones&to=alex-garcia',
      })
    ).toBeNull();

    // Time routes
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/time' })).toEqual({
      kind: 'time',
      title: 'Historical Snapshot',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/time?year=1910' })).toEqual({
      kind: 'time',
      title: 'Historical Snapshot 1910',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/time?era=pioneer' })).toEqual({
      kind: 'time',
      title: 'Historical Snapshot — Pioneer Era',
    });

    // Podcast, index pages, and direct media
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/podcast' })).toEqual({
      kind: 'podcast',
      title: 'Family Podcast',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/stories' })).toEqual({
      kind: 'stories',
      title: 'Family Stories',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/recipes' })).toEqual({
      kind: 'recipes',
      title: 'Family Recipes',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/places' })).toEqual({
      kind: 'places',
      title: 'Places',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/media/m-harbor-letter' })
    ).toEqual({
      kind: 'media',
      title: 'Letter from Portland Harbor',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/media/m-living-photo' })
    ).toBeNull();

    // Edition-specific book routes
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/books?format=portrait-pdf&volume=2' })
    ).toEqual({
      kind: 'book',
      title: 'Volume 2 — Portrait Print PDF — Family Book',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/books?format=epub' })).toEqual({
      kind: 'book',
      title: 'Kindle / E-Reader (EPUB) — Family Book',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/books?volume=2' })).toEqual({
      kind: 'book',
      title: 'Volume 2 — Family Book',
    });

    // Kinship invite previews skip expensive full-table snapshot scans (skipExpensiveEnrichment: true)
    let loadActiveSnapshotCalls = 0;
    const kinshipRepo = {
      ...repo,
      async loadActiveSnapshot() {
        loadActiveSnapshotCalls += 1;
        return repo.loadActiveSnapshot();
      },
    };
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        repository: kinshipRepo,
        nextPath: '/kinship?from=sidney-jones&to=clara-alder',
      })
    ).toEqual({
      kind: 'kinship',
      title: 'Sidney Jones & Clara Alder — Kinship',
    });
    expect(loadActiveSnapshotCalls).toBe(0);

    // Request origin is forwarded to OG asset lookups instead of hardcoded https://kinloom.local
    const seenAssetOrigins: string[] = [];
    const trackingAssetHandler = {
      fetch: async (request: Request): Promise<Response> => {
        seenAssetOrigins.push(new URL(request.url).origin);
        return assetHandler.fetch(request);
      },
    };
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        assetHandler: trackingAssetHandler,
        origin: 'https://archive.example.org',
        nextPath: '/evidence?read=census-1910&page=4',
      })
    ).toEqual({
      kind: 'evidence',
      title: '1910 Federal Census — Page 4',
    });
    expect(seenAssetOrigins).toEqual(['https://archive.example.org']);
  });

  it('excludes living-only places across events, narratives, primary_place_id, and hierarchy while retaining historical, shared, and standalone places', async () => {
    const ports = createInMemoryServerPorts(SITE_CONFIG);
    const repo = ports.repository;
    const author = {
      author_id: 'steward@example.org',
      author_name: 'Steward',
      author_type: 'human' as const,
    };

    await repo.commitAtomicMutations({
      batch_id: null,
      author,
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
          after_json: {
            id: 'p-deceased',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            is_living: false,
            birth_edtf: '1875-03-10',
            death_edtf: '1945-08-22',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed deceased ancestor',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p-living',
          slug: 'alex-garcia',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p-living',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            is_living: true,
            birth_edtf: '1992-06-15',
            death_edtf: '',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
            primary_place_id: 'pl-living-primary',
          },
          summary: 'Seed living relative with primary_place_id',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-town',
          slug: 'springfield-town',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-town',
            slug: 'springfield-town',
            name: 'Springfield',
            full_name: 'Springfield, Illinois',
            place_type: 'town',
            parent_id: null,
            lat: 39.7817,
            lng: -89.6501,
          },
          summary: 'Seed historical parent town',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-historical-mill',
          slug: 'old-mill',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-historical-mill',
            slug: 'old-mill',
            name: 'Old Mill',
            full_name: 'Old Mill, Springfield',
            place_type: 'homestead',
            parent_id: 'pl-town',
            lat: 39.782,
            lng: -89.651,
          },
          summary: 'Seed historical child place',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-living-home',
          slug: 'living-home-address',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-living-home',
            slug: 'living-home-address',
            name: '123 Oak Street',
            full_name: '123 Oak Street, Springfield',
            place_type: 'homestead',
            parent_id: 'pl-town',
            lat: 39.783,
            lng: -89.652,
          },
          summary: 'Seed living-only child street address',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-living-alt',
          slug: 'living-alt-address',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-living-alt',
            slug: 'living-alt-address',
            name: '456 Pine Lane',
            full_name: '456 Pine Lane, Springfield',
            place_type: 'homestead',
            parent_id: 'pl-town',
            lat: 39.784,
            lng: -89.653,
          },
          summary: 'Seed living-only alternate event place',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-living-narrative',
          slug: 'living-cabin',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-living-narrative',
            slug: 'living-cabin',
            name: 'Lake Cabin',
            full_name: 'Lake Cabin, Michigan',
            place_type: 'homestead',
            parent_id: null,
            lat: 44.3148,
            lng: -85.6024,
          },
          summary: 'Seed living-only narrative place',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-living-only-parent',
          slug: 'modern-suburb',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-living-only-parent',
            slug: 'modern-suburb',
            name: 'Cedar Park',
            full_name: 'Cedar Park, Texas',
            place_type: 'town',
            parent_id: null,
            lat: 30.5052,
            lng: -97.8203,
          },
          summary: 'Seed living-only parent town',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-living-primary',
          slug: 'living-primary-residence',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-living-primary',
            slug: 'living-primary-residence',
            name: '789 Maple Drive',
            full_name: '789 Maple Drive, Cedar Park',
            place_type: 'homestead',
            parent_id: 'pl-living-only-parent',
            lat: 30.506,
            lng: -97.821,
          },
          summary: 'Seed place linked only via living primary_place_id',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-shared',
          slug: 'shared-chapel',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-shared',
            slug: 'shared-chapel',
            name: 'St. Jude Chapel',
            full_name: 'St. Jude Chapel, Springfield',
            place_type: 'homestead',
            parent_id: 'pl-town',
            lat: 39.785,
            lng: -89.654,
          },
          summary: 'Seed shared place referenced by deceased and living events',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-shared-named-living',
          slug: 'alex-garcia-chapel',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-shared-named-living',
            slug: 'alex-garcia-chapel',
            name: 'Alex Garcia Chapel',
            full_name: 'Alex Garcia Chapel, Springfield',
            place_type: 'homestead',
            parent_id: 'pl-town',
            lat: 39.786,
            lng: -89.655,
          },
          summary: 'Seed historical place whose title mentions a living relative',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl-standalone',
          slug: 'standalone-county',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'pl-standalone',
            slug: 'standalone-county',
            name: 'Sangamon County',
            full_name: 'Sangamon County, Illinois',
            place_type: 'county',
            parent_id: null,
            lat: 39.7589,
            lng: -89.6589,
          },
          summary: 'Seed standalone gazetteer place with zero references',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'ev-deceased-mill',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'ev-deceased-mill',
            title: 'Worked at Old Mill',
            scope: 'personal',
            event_kind: 'point_event',
            edtf_date: '1905',
            place_id: 'pl-historical-mill',
            participants: [{ person_id: 'p-deceased', role: 'principal' }],
            sources: [],
          },
          summary: 'Deceased event at Old Mill (makes parent town historical)',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'ev-living-home',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'ev-living-home',
            title: 'Residence',
            scope: 'personal',
            event_kind: 'residence_anchor',
            edtf_date: '2020',
            place_id: 'pl-living-home',
            alternate_places: [
              { place_name: '456 Pine Lane', place_id: 'pl-living-alt', source_id: 'src-1' },
            ],
            participants: [{ person_id: 'p-living', role: 'principal' }],
            sources: [],
          },
          summary: 'Living-only event at 123 Oak Street and alternate 456 Pine Lane',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'ev-shared-deceased',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'ev-shared-deceased',
            title: 'Baptism at St. Jude Chapel',
            scope: 'personal',
            event_kind: 'point_event',
            edtf_date: '1875',
            place_id: 'pl-shared',
            participants: [{ person_id: 'p-deceased', role: 'principal' }],
            sources: [],
          },
          summary: 'Deceased event at shared chapel',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'ev-shared-living',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'ev-shared-living',
            title: 'Marriage at St. Jude Chapel',
            scope: 'personal',
            event_kind: 'point_event',
            edtf_date: '2022',
            place_id: 'pl-shared',
            participants: [{ person_id: 'p-living', role: 'principal' }],
            sources: [],
          },
          summary: 'Living event at shared chapel',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'ev-deceased-named-living',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'ev-deceased-named-living',
            title: 'Burial',
            scope: 'personal',
            event_kind: 'point_event',
            edtf_date: '1945',
            place_id: 'pl-shared-named-living',
            participants: [{ person_id: 'p-deceased', role: 'principal' }],
            sources: [],
          },
          summary: 'Deceased event at place naming living relative',
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar-living-cabin',
          slug: 'summer-cabin-notes',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar-living-cabin',
            slug: 'summer-cabin-notes',
            title: 'Summer Notes',
            body_md: 'Synthetic living narrative.',
            person_ids: ['p-living'],
            place_ids: ['pl-living-narrative'],
            source_ids: [],
          },
          summary: 'Living-only narrative referencing Lake Cabin',
        },
      ],
    });

    const baseArgs = {
      repository: repo,
      clock: CLOCK,
      siteConfig: SITE_CONFIG,
      plugins: [] as readonly KinloomServerPlugin[],
      ports,
    };

    // Living-only places (event place_id, event alternate_places, narrative place_ids, primary_place_id, living-only parent, and /map?place=) -> null
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/living-home-address' })
    ).toBeNull();
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/map?place=living-home-address' })
    ).toBeNull();
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/living-alt-address' })
    ).toBeNull();
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/living-cabin' })
    ).toBeNull();
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/living-primary-residence' })
    ).toBeNull();
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/modern-suburb' })
    ).toBeNull();

    // Historical parent town, historical child, shared place, and standalone gazetteer place -> allowed
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/springfield-town' })
    ).toEqual({
      kind: 'place',
      title: 'Springfield, Illinois',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/old-mill' })).toEqual({
      kind: 'place',
      title: 'Old Mill, Springfield',
    });
    expect(await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/shared-chapel' })).toEqual({
      kind: 'place',
      title: 'St. Jude Chapel, Springfield',
    });
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/standalone-county' })
    ).toEqual({
      kind: 'place',
      title: 'Sangamon County, Illinois',
    });

    // Historical place whose name contains a living relative's name still fails closed (defense in depth)
    expect(
      await resolveInvitePreviewDestination({ ...baseArgs, nextPath: '/place/alex-garcia-chapel' })
    ).toBeNull();

    // Fallback to loadActiveSnapshot when loadActiveEntitiesByTypes is omitted
    const snapshotOnlyRepo = {
      getHeadRevisionId: () => repo.getHeadRevisionId(),
      getEntity: repo.getEntity.bind(repo),
      ...(repo.getEntityBySlug ? { getEntityBySlug: repo.getEntityBySlug.bind(repo) } : {}),
      ...(repo.getEntitiesBatch ? { getEntitiesBatch: repo.getEntitiesBatch.bind(repo) } : {}),
      getLivingPersonIds: repo.getLivingPersonIds.bind(repo),
      loadActiveSnapshot: () => repo.loadActiveSnapshot(),
    };
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        repository: snapshotOnlyRepo,
        nextPath: '/place/living-home-address',
      })
    ).toBeNull();
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        repository: snapshotOnlyRepo,
        nextPath: '/place/springfield-town',
      })
    ).toEqual({
      kind: 'place',
      title: 'Springfield, Illinois',
    });

    // Fail closed when loadActiveSnapshot throws
    const throwingSnapshotRepo = {
      ...snapshotOnlyRepo,
      loadActiveSnapshot: async () => {
        throw new Error('snapshot unavailable');
      },
    };
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        repository: throwingSnapshotRepo,
        nextPath: '/place/springfield-town',
      })
    ).toBeNull();

    // Fail closed when loadActiveSnapshot returns malformed entities payload
    const malformedSnapshotRepo = {
      ...snapshotOnlyRepo,
      loadActiveSnapshot: async () =>
        ({
          head_revision_id: asRevisionId(1),
          entities: null,
          kinship: [],
        }) as unknown as Awaited<ReturnType<EntityReadStore['loadActiveSnapshot']>>,
    };
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        repository: malformedSnapshotRepo,
        nextPath: '/place/springfield-town',
      })
    ).toBeNull();

    // Fail closed when an active event row in snapshot is malformed
    const malformedRowRepo = {
      ...snapshotOnlyRepo,
      loadActiveSnapshot: async () => ({
        head_revision_id: asRevisionId(1),
        entities: [
          {
            entity_type: 'event' as const,
            entity_id: 'ev-corrupt',
            slug: null,
            data: { broken: true },
            current_revision_id: asRevisionId(1),
            has_primary_source: false,
            updated_at: CLOCK.nowIso(),
            deleted_at: null,
          },
        ],
        kinship: [],
      }),
    };
    expect(
      await resolveInvitePreviewDestination({
        ...baseArgs,
        repository: malformedRowRepo,
        nextPath: '/place/springfield-town',
      })
    ).toBeNull();
  });
});
