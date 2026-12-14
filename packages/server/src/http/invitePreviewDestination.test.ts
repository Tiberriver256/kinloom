import {
  asRevisionId,
  type Clock,
  type EntityPayload,
  type EntityReadStore,
  type EntityType,
  parseKinloomConfig,
  type StoredEntityRecord,
  type StoredEntityRow,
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
});
