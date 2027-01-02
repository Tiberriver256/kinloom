import {
  type ArchiveRepository,
  type Clock,
  type EntitySlugLookupKey,
  entitySlugLookupCompositeKey,
  type KinloomServerPluginReadonlySettingsContext,
  type PluginSettingScalarValue,
  type PluginSettingsSchema,
  type PluginSettingsStore,
  parseEntityPayload,
  type StoredEntityRow,
} from '@kinloom/core';
import { KinloomHttpError } from '../errors.js';
import { jsonResponse } from '../http/httpPrimitives.js';
import type {
  KinloomServerPlugin,
  KinloomServerPorts,
  ServerRequestResponseEvent,
} from '../http/pluginLifecycle.js';
import { KINLOOM_SERVER_VERSION } from '../version.js';
import {
  buildEntityRouteKey,
  computeCacheSummary,
  fillDailySeries,
  formatUtcDayBucket,
  isBotUserAgent,
  isPrefetchRequest,
  parseVisitRouteCandidate,
  shiftUtcDay,
  shouldRecordPageVisit,
  staticRouteLabel,
  trendLengthForWindow,
  windowSinceDayUtc,
} from './pageVisitStatsRules.js';
import { InMemoryPageVisitStatsStore } from './pageVisitStatsStore.js';
import {
  type AdminObservabilityStatsResponse,
  AdminObservabilityStatsResponseSchema,
  type ObservabilityStatsWindow,
  ObservabilityStatsWindowSchema,
  PAGE_VISIT_STATS_ADMIN_ROUTE,
  PAGE_VISIT_STATS_BEACON_ROUTE,
  PAGE_VISIT_STATS_CONFIG_ROUTE,
  PAGE_VISIT_STATS_PLUGIN_ID,
  PAGE_VISIT_STATS_PRIVACY_DISCLOSURE_ID,
  PAGE_VISIT_STATS_PRIVACY_SUMMARY,
  PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE,
  PageVisitBeaconRequestSchema,
  type PageVisitEntityKind,
  type PageVisitStatsStore,
  type PageVisitTopRow,
  type PublicObservabilityConfigResponse,
  PublicObservabilityConfigResponseSchema,
  type PublicPageVisitCountResponse,
  PublicPageVisitCountResponseSchema,
  type TopVisitedPage,
} from './pageVisitStatsTypes.js';

export {
  buildContiguousUtcDays,
  buildEntityRouteKey,
  computeCacheSummary,
  fillDailySeries,
  formatUtcDayBucket,
  isBotUserAgent,
  isPrefetchRequest,
  type ParsedVisitCandidate,
  parseVisitRouteCandidate,
  shiftUtcDay,
  shouldRecordPageVisit,
  staticRouteLabel,
  trendLengthForWindow,
  windowSinceDayUtc,
} from './pageVisitStatsRules.js';
export { InMemoryPageVisitStatsStore } from './pageVisitStatsStore.js';
export {
  type AdminObservabilityStatsResponse,
  AdminObservabilityStatsResponseSchema,
  type DailyVisitPoint,
  DailyVisitPointSchema,
  type ObservabilityCacheOutcome,
  type ObservabilityCacheSummary,
  ObservabilityCacheSummarySchema,
  type ObservabilityCacheTotals,
  type ObservabilityStatsWindow,
  ObservabilityStatsWindowSchema,
  PAGE_VISIT_STATS_ADMIN_ROUTE,
  PAGE_VISIT_STATS_BEACON_ROUTE,
  PAGE_VISIT_STATS_CONFIG_ROUTE,
  PAGE_VISIT_STATS_PLUGIN_ID,
  PAGE_VISIT_STATS_PRIVACY_DISCLOSURE_ID,
  PAGE_VISIT_STATS_PRIVACY_SUMMARY,
  PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE,
  type PageVisitBeaconRequest,
  PageVisitBeaconRequestSchema,
  type PageVisitEntityKind,
  PageVisitEntityKindSchema,
  type PageVisitIncrementInput,
  type PageVisitStatsStore,
  type PageVisitStatsSummary,
  type PageVisitStatsSummaryRequest,
  type PageVisitTopRow,
  type PublicObservabilityConfigResponse,
  PublicObservabilityConfigResponseSchema,
  type PublicPageVisitCountResponse,
  PublicPageVisitCountResponseSchema,
  type TopVisitedPage,
  TopVisitedPageSchema,
  type UtcDayBucket,
  UtcDayBucketSchema,
} from './pageVisitStatsTypes.js';

export interface PageVisitStatsPluginOptions {
  /**
   * When false, returns a completely inert plugin with zero lifecycle hooks, zero routes,
   * zero privacy document contributions, and zero storage writes.
   * Defaults to true when the factory is explicitly invoked.
   */
  readonly enabled?: boolean;
  /** Optional explicit stats store. Falls back to ports.pageVisitStatsStore, then an in-memory store. */
  readonly store?: PageVisitStatsStore;
  /** Optional deterministic clock override for UTC day bucketing and response timestamps. */
  readonly clock?: Clock;
  /**
   * Enables the read-only public single-page visit count endpoint and UI badges for deceased people,
   * places, and non-living narratives. Strictly OFF by default.
   */
  readonly publicVisitBadges?: boolean;
  /**
   * Minimum role for read-only observability endpoints (`/api/observability/config`,
   * `/api/observability/page-visits`, `/api/observability/page-visits/beacon`).
   * Defaults to 'archive_read' ('viewer' on private archives, 'public' on public archives).
   */
  readonly publicEndpointMinRole?: 'public' | 'archive_read' | 'viewer';
  /** Default stats window for GET /api/admin/observability/stats. Defaults to '30d'. */
  readonly defaultWindow?: ObservabilityStatsWindow;
  /** Max rows returned in top_pages. Defaults to 15 (clamped 1..50). */
  readonly topPagesLimit?: number;
  /** Max rows returned per category in top_by_kind. Defaults to 10 (clamped 1..25). */
  readonly topByKindLimit?: number;
  /**
   * Optional TTL (ms) for reusing hydrated persisted plugin settings inside one isolate
   * before re-reading `pluginSettingsStore.getSettings`. Updated synchronously by
   * `onSettingsUpdated`. Defaults to 30,000 ms.
   */
  readonly settingsCacheTtlMs?: number;
}

interface SafeEntityInfo {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
}

interface SafeArchiveEntityCatalog {
  readonly headRevisionId: number;
  readonly deceasedPeopleByKey: ReadonlyMap<string, SafeEntityInfo>;
  readonly placesByKey: ReadonlyMap<string, SafeEntityInfo>;
  readonly publicNarrativesByKey: ReadonlyMap<string, SafeEntityInfo>;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function isWindowValue(value: unknown): value is ObservabilityStatsWindow {
  return value === '7d' || value === '30d' || value === 'all';
}

interface ParsedPersonRef {
  readonly id: string;
  readonly slug: string;
  readonly full_name: string;
  readonly is_living: boolean;
  readonly death_edtf?: string | undefined;
}

interface ParsedNarrativeRef {
  readonly id: string;
  readonly slug?: string;
  readonly title: string;
  readonly subject_person_id?: string | undefined;
  readonly person_ids?: readonly string[];
}

function isExplicitlyLivingPerson(person: ParsedPersonRef): boolean {
  return person.is_living === true || person.full_name.trim() === 'Living';
}

function hasExplicitDeathDate(person: ParsedPersonRef): boolean {
  return typeof person.death_edtf === 'string' && person.death_edtf.trim().length > 0;
}

function isLivingPersonEntity(person: ParsedPersonRef, livingIds: ReadonlySet<string>): boolean {
  return livingIds.has(person.id) || isExplicitlyLivingPerson(person);
}

function hasNarrativePersonLinks(narrative: {
  readonly subject_person_id?: string | undefined;
  readonly person_ids?: readonly string[] | undefined;
}): boolean {
  return narrative.subject_person_id !== undefined || (narrative.person_ids?.length ?? 0) > 0;
}

function isNarrativeLinkedToLiving(
  narrative: {
    readonly subject_person_id?: string | undefined;
    readonly person_ids?: readonly string[] | undefined;
  },
  livingIds: ReadonlySet<string>
): boolean {
  if (narrative.subject_person_id !== undefined && livingIds.has(narrative.subject_person_id)) {
    return true;
  }
  const linkedPeople = narrative.person_ids ?? [];
  return linkedPeople.some((personId) => livingIds.has(personId));
}

async function buildSafeEntityCatalog(repository: ArchiveRepository): Promise<SafeArchiveEntityCatalog> {
  const [snapshot, livingIds] = await Promise.all([
    typeof repository.loadActiveEntitiesByTypes === 'function'
      ? repository.loadActiveEntitiesByTypes(['person', 'place', 'narrative'])
      : repository.loadActiveSnapshot(),
    repository.getLivingPersonIds(),
  ]);

  const allLivingIds = new Set<string>(livingIds);
  const deceasedPeopleByKey = new Map<string, SafeEntityInfo>();
  const placesByKey = new Map<string, SafeEntityInfo>();
  const parsedNarratives: ParsedNarrativeRef[] = [];

  for (const row of snapshot.entities) {
    if (row.deleted_at) {
      continue;
    }
    if (row.entity_type === 'person') {
      const person = parseEntityPayload('person', row.data);
      if (isLivingPersonEntity(person, allLivingIds)) {
        allLivingIds.add(person.id);
      } else {
        const info: SafeEntityInfo = {
          id: person.id,
          slug: person.slug,
          title: person.full_name.trim() || person.slug,
        };
        deceasedPeopleByKey.set(person.slug, info);
        deceasedPeopleByKey.set(person.id, info);
      }
    } else if (row.entity_type === 'place') {
      const place = parseEntityPayload('place', row.data);
      const info: SafeEntityInfo = {
        id: place.id,
        slug: place.slug,
        title: (place.full_name || place.name).trim() || place.slug,
      };
      placesByKey.set(place.slug, info);
      placesByKey.set(place.id, info);
    } else if (row.entity_type === 'narrative') {
      parsedNarratives.push(parseEntityPayload('narrative', row.data));
    }
  }

  const publicNarrativesByKey = new Map<string, SafeEntityInfo>();
  for (const narrative of parsedNarratives) {
    if (isNarrativeLinkedToLiving(narrative, allLivingIds)) {
      continue;
    }
    const slug = narrative.slug || narrative.id;
    const info: SafeEntityInfo = {
      id: narrative.id,
      slug,
      title: narrative.title.trim() || slug,
    };
    publicNarrativesByKey.set(slug, info);
    publicNarrativesByKey.set(narrative.id, info);
  }

  const headRevisionId = Number(snapshot.head_revision_id);
  return {
    headRevisionId: Number.isSafeInteger(headRevisionId) && headRevisionId >= 0 ? headRevisionId : 0,
    deceasedPeopleByKey,
    placesByKey,
    publicNarrativesByKey,
  };
}

async function resolveSafeSingleEntity(
  repository: ArchiveRepository,
  kind: Exclude<PageVisitEntityKind, 'route'>,
  rawSlug: string
): Promise<SafeEntityInfo | null> {
  if (typeof repository.getEntityBySlug === 'function') {
    const row = await repository.getEntityBySlug(kind, rawSlug);
    if (!row || row.deleted_at !== null) {
      return null;
    }

    if (kind === 'place') {
      const place = parseEntityPayload('place', row.data);
      return {
        id: place.id,
        slug: place.slug,
        title: (place.full_name || place.name).trim() || place.slug,
      };
    }

    if (kind === 'person') {
      const person = parseEntityPayload('person', row.data);
      if (isExplicitlyLivingPerson(person)) {
        return null;
      }
      // Per resolveEffectiveLiving in @kinloom/core, an explicit death_edtf with is_living: false
      // and a non-placeholder name is definitively deceased; skip getLivingPersonIds() statelessly.
      if (!hasExplicitDeathDate(person)) {
        const livingIds = await repository.getLivingPersonIds();
        if (livingIds.has(person.id)) {
          return null;
        }
      }
      return {
        id: person.id,
        slug: person.slug,
        title: person.full_name.trim() || person.slug,
      };
    }

    const narrative = parseEntityPayload('narrative', row.data);
    if (hasNarrativePersonLinks(narrative)) {
      const livingIds = await repository.getLivingPersonIds();
      if (isNarrativeLinkedToLiving(narrative, livingIds)) {
        return null;
      }
    }
    const slug = narrative.slug || narrative.id;
    return {
      id: narrative.id,
      slug,
      title: narrative.title.trim() || slug,
    };
  }

  const catalog = await buildSafeEntityCatalog(repository);
  if (kind === 'person') {
    return catalog.deceasedPeopleByKey.get(rawSlug) ?? null;
  }
  if (kind === 'place') {
    return catalog.placesByKey.get(rawSlug) ?? null;
  }
  return catalog.publicNarrativesByKey.get(rawSlug) ?? null;
}

function observabilityReadCacheControl(mode: 'private' | 'public' | undefined): string {
  return mode === 'public' ? 'no-cache' : 'private, no-cache';
}

function buildSettingsSchema(defaults: {
  readonly publicVisitBadges: boolean;
  readonly defaultWindow: ObservabilityStatsWindow;
}): PluginSettingsSchema {
  return {
    title: 'Page Visit Stats & Privacy-First Observability',
    description:
      'Configure privacy-first, cookie-free aggregate page visit tracking and optional per-page visit badges (strictly excluding living relatives).',
    sections: [
      {
        id: 'tracking_status',
        title: 'Aggregate Counter Status',
        description:
          'Read-only runtime status of the privacy-first counter store and Workers Observability pairing.',
        fields: [
          {
            key: 'tracking_status',
            label: 'Visit Tracking Status',
            type: 'readonly',
            defaultValue: 'active',
          },
          {
            key: 'storage_adapter',
            label: 'Stats Store Adapter',
            type: 'readonly',
            defaultValue: 'in-memory',
          },
          {
            key: 'public_badges_status',
            label: 'Public Page Visit Badges',
            type: 'readonly',
            defaultValue: defaults.publicVisitBadges ? 'enabled' : 'disabled',
          },
        ],
      },
      {
        id: 'display_preferences',
        title: 'Display Preferences',
        description:
          'Control whether subtle aggregate visit counts appear on deceased person, place, and narrative pages.',
        fields: [
          {
            key: 'show_public_visit_badges',
            label: 'Show public visit counts on entity pages',
            type: 'boolean',
            defaultValue: defaults.publicVisitBadges,
            helpText:
              'When enabled, exposes read-only aggregate visit counts for deceased people, places, and non-living narratives. Living relatives are always excluded.',
          },
          {
            key: 'default_window',
            label: 'Default Admin Stats Window',
            type: 'select',
            required: true,
            defaultValue: defaults.defaultWindow,
            helpText: 'Default rolling time window shown in the Admin Settings observability dashboard.',
            options: [
              { value: '7d', label: 'Last 7 days' },
              { value: '30d', label: 'Last 30 days' },
              { value: 'all', label: 'All time' },
            ],
          },
        ],
      },
    ],
  };
}

function resolveStore(
  explicitStore: PageVisitStatsStore | undefined,
  ports: KinloomServerPorts | undefined,
  fallbackStore: InMemoryPageVisitStatsStore
): PageVisitStatsStore {
  return explicitStore ?? ports?.pageVisitStatsStore ?? fallbackStore;
}

const EMPTY_LIVING_PERSON_IDS: ReadonlySet<string> = new Set<string>();
const FALLBACK_SLUG_LOOKUP_CONCURRENCY = 8;

function normalizeHeadRevisionId(rawHeadRevisionId: unknown): number {
  const headRevisionId = Number(rawHeadRevisionId);
  return Number.isSafeInteger(headRevisionId) && headRevisionId >= 0 ? headRevisionId : 0;
}

function extractTopRowSlugKey(row: PageVisitTopRow): string {
  return row.entity_slug ?? row.route_key.split('/').filter(Boolean)[1] ?? '';
}

function collectTopRowSlugLookupKeys(
  rowGroups: readonly (readonly PageVisitTopRow[])[]
): EntitySlugLookupKey[] {
  const seen = new Set<string>();
  const keys: EntitySlugLookupKey[] = [];
  for (const rows of rowGroups) {
    for (const row of rows) {
      if (row.entity_kind === 'route') {
        continue;
      }
      const slugKey = extractTopRowSlugKey(row);
      if (!slugKey) {
        continue;
      }
      const composite = entitySlugLookupCompositeKey(row.entity_kind, slugKey);
      if (seen.has(composite)) {
        continue;
      }
      seen.add(composite);
      keys.push({ entityType: row.entity_kind, slugOrId: slugKey });
    }
  }
  return keys;
}

async function fetchSlugsWithBoundedConcurrency(
  getEntityBySlug: NonNullable<ArchiveRepository['getEntityBySlug']>,
  keys: readonly EntitySlugLookupKey[],
  concurrency: number
): Promise<Map<string, StoredEntityRow | null>> {
  const result = new Map<string, StoredEntityRow | null>();
  if (keys.length === 0) {
    return result;
  }
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, keys.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < keys.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      const key = keys[currentIndex];
      if (!key) {
        continue;
      }
      const row = await getEntityBySlug(key.entityType, key.slugOrId);
      result.set(entitySlugLookupCompositeKey(key.entityType, key.slugOrId), row);
    }
  });
  await Promise.all(workers);
  return result;
}

function buildSafeCatalogFromBatchRows(
  keys: readonly EntitySlugLookupKey[],
  rowsByKey: ReadonlyMap<string, StoredEntityRow | null>,
  livingIds: ReadonlySet<string>,
  headRevisionId: number
): SafeArchiveEntityCatalog {
  const effectiveLivingIds = new Set<string>(livingIds);
  const deceasedPeopleByKey = new Map<string, SafeEntityInfo>();
  const placesByKey = new Map<string, SafeEntityInfo>();
  const publicNarrativesByKey = new Map<string, SafeEntityInfo>();
  const narrativeCandidates: Array<{ readonly key: EntitySlugLookupKey; readonly row: StoredEntityRow }> = [];

  for (const key of keys) {
    const composite = entitySlugLookupCompositeKey(key.entityType, key.slugOrId);
    const row = rowsByKey.get(composite);
    if (!row || row.deleted_at !== null) {
      continue;
    }

    if (key.entityType === 'person') {
      const person = parseEntityPayload('person', row.data);
      if (isLivingPersonEntity(person, effectiveLivingIds)) {
        effectiveLivingIds.add(person.id);
        continue;
      }
      const info: SafeEntityInfo = {
        id: person.id,
        slug: person.slug,
        title: person.full_name.trim() || person.slug,
      };
      deceasedPeopleByKey.set(key.slugOrId, info);
      deceasedPeopleByKey.set(person.slug, info);
      deceasedPeopleByKey.set(person.id, info);
      continue;
    }

    if (key.entityType === 'place') {
      const place = parseEntityPayload('place', row.data);
      const info: SafeEntityInfo = {
        id: place.id,
        slug: place.slug,
        title: (place.full_name || place.name).trim() || place.slug,
      };
      placesByKey.set(key.slugOrId, info);
      placesByKey.set(place.slug, info);
      placesByKey.set(place.id, info);
      continue;
    }

    narrativeCandidates.push({ key, row });
  }

  for (const { key, row } of narrativeCandidates) {
    const narrative = parseEntityPayload('narrative', row.data);
    if (isNarrativeLinkedToLiving(narrative, effectiveLivingIds)) {
      continue;
    }
    const slug = narrative.slug || narrative.id;
    const info: SafeEntityInfo = {
      id: narrative.id,
      slug,
      title: narrative.title.trim() || slug,
    };
    publicNarrativesByKey.set(key.slugOrId, info);
    publicNarrativesByKey.set(slug, info);
    publicNarrativesByKey.set(narrative.id, info);
  }

  return {
    headRevisionId,
    deceasedPeopleByKey,
    placesByKey,
    publicNarrativesByKey,
  };
}

/**
 * Resolves only the entity slugs needed for `GET /api/admin/observability/stats` and applies
 * living-person privacy redaction (excluding soft-deleted rows, living people, and narratives
 * linked to living people). Falls back to bounded parallel `getEntityBySlug` calls when
 * `getEntitiesBySlugsBatch` is absent, and to `buildSafeEntityCatalog` only when neither
 * targeted method exists.
 */
async function resolveSafeEntityCatalogForTopRows(
  repository: ArchiveRepository,
  lookupKeys: readonly EntitySlugLookupKey[],
  headRevisionId: number
): Promise<SafeArchiveEntityCatalog> {
  if (lookupKeys.length === 0) {
    return {
      headRevisionId,
      deceasedPeopleByKey: new Map(),
      placesByKey: new Map(),
      publicNarrativesByKey: new Map(),
    };
  }

  const needsLivingIds = lookupKeys.some(
    (key) => key.entityType === 'person' || key.entityType === 'narrative'
  );

  if (typeof repository.getEntitiesBySlugsBatch === 'function') {
    const [rowsByKey, livingIds] = needsLivingIds
      ? await Promise.all([repository.getEntitiesBySlugsBatch(lookupKeys), repository.getLivingPersonIds()])
      : [await repository.getEntitiesBySlugsBatch(lookupKeys), EMPTY_LIVING_PERSON_IDS];
    return buildSafeCatalogFromBatchRows(lookupKeys, rowsByKey, livingIds, headRevisionId);
  }

  if (typeof repository.getEntityBySlug === 'function') {
    const getEntityBySlug = repository.getEntityBySlug.bind(repository);
    const [rowsByKey, livingIds] = needsLivingIds
      ? await Promise.all([
          fetchSlugsWithBoundedConcurrency(getEntityBySlug, lookupKeys, FALLBACK_SLUG_LOOKUP_CONCURRENCY),
          repository.getLivingPersonIds(),
        ])
      : [
          await fetchSlugsWithBoundedConcurrency(
            getEntityBySlug,
            lookupKeys,
            FALLBACK_SLUG_LOOKUP_CONCURRENCY
          ),
          EMPTY_LIVING_PERSON_IDS,
        ];
    return buildSafeCatalogFromBatchRows(lookupKeys, rowsByKey, livingIds, headRevisionId);
  }

  return buildSafeEntityCatalog(repository);
}

function resolveTopRowToSafeEntry(
  row: PageVisitTopRow,
  catalog: SafeArchiveEntityCatalog
): TopVisitedPage | null {
  if (row.entity_kind === 'route') {
    return {
      route_key: row.route_key,
      entity_kind: 'route',
      entity_slug: null,
      title: staticRouteLabel(row.route_key),
      views: row.views,
    };
  }
  const slugKey = extractTopRowSlugKey(row);
  if (!slugKey) {
    return null;
  }
  if (row.entity_kind === 'person') {
    const info = catalog.deceasedPeopleByKey.get(slugKey);
    if (!info) {
      return null;
    }
    return {
      route_key: buildEntityRouteKey('person', info.slug),
      entity_kind: 'person',
      entity_slug: info.slug,
      title: info.title,
      views: row.views,
    };
  }
  if (row.entity_kind === 'place') {
    const info = catalog.placesByKey.get(slugKey);
    if (!info) {
      return null;
    }
    return {
      route_key: buildEntityRouteKey('place', info.slug),
      entity_kind: 'place',
      entity_slug: info.slug,
      title: info.title,
      views: row.views,
    };
  }
  const info = catalog.publicNarrativesByKey.get(slugKey);
  if (!info) {
    return null;
  }
  return {
    route_key: buildEntityRouteKey('narrative', info.slug),
    entity_kind: 'narrative',
    entity_slug: info.slug,
    title: info.title,
    views: row.views,
  };
}

function resolvePublicCountQuery(
  url: URL
): { readonly kind: Exclude<PageVisitEntityKind, 'route'>; readonly rawSlug: string } | null {
  const kindParam = url.searchParams.get('kind')?.trim().toLowerCase();
  const slugParam = url.searchParams.get('slug')?.trim();
  if (
    (kindParam === 'person' || kindParam === 'place' || kindParam === 'narrative') &&
    slugParam &&
    slugParam.length > 0
  ) {
    return { kind: kindParam, rawSlug: slugParam };
  }

  const pathParam = url.searchParams.get('path')?.trim();
  if (pathParam) {
    const parsed = parseVisitRouteCandidate(pathParam);
    if (parsed && parsed.kind !== 'route') {
      return { kind: parsed.kind, rawSlug: parsed.rawSlug };
    }
  }

  return null;
}

function hasActiveWorkersObservability(ports: KinloomServerPorts | undefined): boolean {
  return Boolean(ports?.plugins?.some((plugin) => plugin.observabilityFlags?.enabled === true));
}

/**
 * Optional, off-by-default privacy-first server plugin that records cookie-free aggregate page
 * visits per normalized route/entity slug and UTC day, serves admin observability stats, and
 * optionally exposes read-only single-page visit counts for deceased people, places, and narratives.
 */
const PAGE_VISIT_STATS_DOCS = {
  id: 'docs-page-visit-stats',
  title: 'Page Visit Stats',
  summary:
    'Privacy-preserving aggregate view counts for deceased people, places, and narratives without cookies or IP storage.',
  sections: [
    {
      id: 'privacy-model',
      heading: 'Zero-Cookie Aggregate Counting',
      markdown:
        'Counts aggregate page views for deceased archive entities only. Living people are strictly excluded, and no visitor IP addresses, cookies, or tracking fingerprints are stored.',
    },
    {
      id: 'administration',
      heading: 'Configuration & Badges',
      markdown:
        'Configure tracking status and public badge visibility under **Plugins & Publishing**. Pair with the Page Visit Stats UI plugin to display counters and admin analytics panels.',
    },
  ],
} as const;

export function createPageVisitStatsPlugin(options: PageVisitStatsPluginOptions = {}): KinloomServerPlugin {
  if (options.enabled === false) {
    return {
      id: PAGE_VISIT_STATS_PLUGIN_ID,
      name: 'Page Visit Stats (disabled)',
      documentation: PAGE_VISIT_STATS_DOCS,
      version: KINLOOM_SERVER_VERSION,
      changelog: [
        {
          version: '0.61.0',
          date: '2026-11-28',
          summary: 'Privacy-first page visit stats, SPA visit beacon, and public badge toggle.',
          changes: [
            {
              category: 'added',
              text: 'Privacy-first page visit stats, SPA visit beacon, and public badge toggle.',
            },
          ],
        },
      ],
      status: 'disabled',
      getStatus: () => ({ status: 'disabled', detail: 'Disabled via plugin options' }),
    };
  }

  const fallbackStore = new InMemoryPageVisitStatsStore();
  let publicVisitBadges = options.publicVisitBadges ?? false;
  let defaultWindow: ObservabilityStatsWindow = options.defaultWindow ?? '30d';
  const topPagesLimit = clampInt(options.topPagesLimit, 15, 1, 50);
  const topByKindLimit = clampInt(options.topByKindLimit, 10, 1, 25);
  const publicEndpointMinRole = options.publicEndpointMinRole ?? 'archive_read';
  const settingsCacheTtlMs = Math.max(0, options.settingsCacheTtlMs ?? 30_000);
  let lastHydratedAtMs: number | null = null;
  let lastHydratedStore: PluginSettingsStore | null = null;
  let lastHydratedClock: Clock | undefined = options.clock;

  const settingsSchema = buildSettingsSchema({
    publicVisitBadges,
    defaultWindow,
  });

  function resolveClock(ports: KinloomServerPorts | undefined): Clock | undefined {
    return options.clock ?? ports?.clock;
  }

  function readCacheClockMs(clock: Clock | undefined): number {
    if (clock) {
      const parsed = Date.parse(clock.nowIso());
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
    return Date.now();
  }

  async function resolvePersistedPreferences(ports: KinloomServerPorts): Promise<{
    readonly showPublicBadges: boolean;
    readonly preferredWindow: ObservabilityStatsWindow;
  }> {
    const settingsStore = ports.pluginSettingsStore;
    if (settingsStore) {
      const clock = resolveClock(ports);
      const nowMs = readCacheClockMs(clock);
      const cacheFresh =
        settingsCacheTtlMs > 0 &&
        lastHydratedStore === settingsStore &&
        lastHydratedAtMs !== null &&
        nowMs >= lastHydratedAtMs &&
        nowMs - lastHydratedAtMs < settingsCacheTtlMs;
      if (!cacheFresh) {
        // Hydrate independently in the current request context; never share Promises across requests (Error 1101).
        try {
          const stored = await settingsStore.getSettings(PAGE_VISIT_STATS_PLUGIN_ID);
          if (stored) {
            if (typeof stored.values['show_public_visit_badges'] === 'boolean') {
              publicVisitBadges = stored.values['show_public_visit_badges'];
            }
            if (isWindowValue(stored.values['default_window'])) {
              defaultWindow = stored.values['default_window'];
            }
          }
          lastHydratedStore = settingsStore;
          lastHydratedClock = clock;
          lastHydratedAtMs = readCacheClockMs(clock);
        } catch {
          // Fall back to in-memory options if plugin settings table is unavailable.
        }
      }
    }
    return { showPublicBadges: publicVisitBadges, preferredWindow: defaultWindow };
  }

  function readNowIso(ports: KinloomServerPorts | undefined): string {
    const clock = resolveClock(ports);
    return clock ? clock.nowIso() : new Date().toISOString();
  }

  return {
    id: PAGE_VISIT_STATS_PLUGIN_ID,
    name: 'Page Visit Stats',
    documentation: PAGE_VISIT_STATS_DOCS,
    version: KINLOOM_SERVER_VERSION,
    status: 'active',
    changelog: [
      {
        version: '0.61.0',
        date: '2026-11-28',
        summary: 'Privacy-first page visit stats, SPA visit beacon, and public badge toggle.',
        changes: [
          {
            category: 'added',
            text: 'Privacy-first page visit stats, SPA visit beacon, and public badge toggle.',
          },
        ],
      },
    ],
    settingsSchema,
    documentContributions: {
      privacyDisclosures: [
        {
          id: PAGE_VISIT_STATS_PRIVACY_DISCLOSURE_ID,
          summary: PAGE_VISIT_STATS_PRIVACY_SUMMARY,
          replacesZeroAnalyticsClaim: false,
        },
      ],
    },
    getStatus: () => ({
      status: 'active',
      detail: publicVisitBadges ? 'aggregate-counts, public-badges' : 'aggregate-counts',
    }),
    getReadonlySettings: (
      ctx: KinloomServerPluginReadonlySettingsContext
    ): Readonly<Record<string, PluginSettingScalarValue>> => {
      const serverPorts = ctx.ports as KinloomServerPorts;
      const store = resolveStore(options.store, serverPorts, fallbackStore);
      const badgesOn =
        typeof ctx.values['show_public_visit_badges'] === 'boolean'
          ? ctx.values['show_public_visit_badges']
          : publicVisitBadges;
      return {
        tracking_status: 'active',
        storage_adapter: store.adapterKind ?? 'custom',
        public_badges_status: badgesOn ? 'enabled' : 'disabled',
      };
    },
    onSettingsUpdated: (event) => {
      if (typeof event.values['show_public_visit_badges'] === 'boolean') {
        publicVisitBadges = event.values['show_public_visit_badges'];
      }
      if (isWindowValue(event.values['default_window'])) {
        defaultWindow = event.values['default_window'];
      }
      if (lastHydratedStore !== null) {
        lastHydratedAtMs = readCacheClockMs(lastHydratedClock);
      }
    },

    routes: [
      {
        method: 'GET',
        pathPrefix: PAGE_VISIT_STATS_ADMIN_ROUTE,
        minRole: 'admin',
        async handle(ctx): Promise<Response> {
          if (ctx.url.pathname.replace(/\/+$/, '') !== PAGE_VISIT_STATS_ADMIN_ROUTE) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
          }

          const serverPorts = ctx.ports as KinloomServerPorts;
          const store = resolveStore(options.store, serverPorts, fallbackStore);
          const prefs = await resolvePersistedPreferences(serverPorts);

          const rawWindow = ctx.url.searchParams.get('window');
          let activeWindow: ObservabilityStatsWindow = prefs.preferredWindow;
          if (rawWindow !== null && rawWindow.trim().length > 0) {
            const parsedWindow = ObservabilityStatsWindowSchema.safeParse(rawWindow.trim());
            if (!parsedWindow.success) {
              throw new KinloomHttpError(
                400,
                'VALIDATION_ERROR',
                `Invalid window '${rawWindow}'. Expected one of: 7d, 30d, all.`
              );
            }
            activeWindow = parsedWindow.data;
          }

          const nowIso = readNowIso(serverPorts);
          const todayUtc = formatUtcDayBucket(nowIso);
          const since7d = shiftUtcDay(todayUtc, -6);
          const since30d = shiftUtcDay(todayUtc, -29);
          const windowSince = windowSinceDayUtc(todayUtc, activeWindow);
          const trendDays = trendLengthForWindow(activeWindow);
          const trendSince = shiftUtcDay(todayUtc, -(trendDays - 1));
          const fetchOverprovision = 20;

          let rawHeadRevisionId: unknown;
          let views7d: number;
          let views30d: number;
          let viewsAllTime: number;
          let sparseDaily: readonly { readonly day_utc: string; readonly views: number }[];
          let rawTopAll: readonly PageVisitTopRow[];
          let rawTopPeople: readonly PageVisitTopRow[];
          let rawTopPlaces: readonly PageVisitTopRow[];
          let rawTopNarratives: readonly PageVisitTopRow[];
          let cacheTotals: {
            readonly hits: number;
            readonly misses: number;
            readonly not_modified: number;
          };

          if (typeof store.getStatsSummary === 'function') {
            const [headRev, summary] = await Promise.all([
              serverPorts.repository.getHeadRevisionId(),
              store.getStatsSummary({
                since7d,
                since30d,
                windowSince,
                trendSince,
                trendUntil: todayUtc,
                topPagesLimit: topPagesLimit + fetchOverprovision,
                topByKindLimit: topByKindLimit + fetchOverprovision,
              }),
            ]);
            rawHeadRevisionId = headRev;
            views7d = summary.views7d;
            views30d = summary.views30d;
            viewsAllTime = summary.viewsAllTime;
            sparseDaily = summary.dailySeries;
            rawTopAll = summary.topAll;
            rawTopPeople = summary.topPeople;
            rawTopPlaces = summary.topPlaces;
            rawTopNarratives = summary.topNarratives;
            cacheTotals = summary.cacheTotals;
          } else {
            [
              rawHeadRevisionId,
              views7d,
              views30d,
              viewsAllTime,
              sparseDaily,
              rawTopAll,
              rawTopPeople,
              rawTopPlaces,
              rawTopNarratives,
              cacheTotals,
            ] = await Promise.all([
              serverPorts.repository.getHeadRevisionId(),
              store.getTotalViews({ sinceDayUtc: since7d }),
              store.getTotalViews({ sinceDayUtc: since30d }),
              store.getTotalViews(),
              store.getDailySeries({ sinceDayUtc: trendSince, untilDayUtc: todayUtc }),
              store.getTopPages({ sinceDayUtc: windowSince, limit: topPagesLimit + fetchOverprovision }),
              store.getTopPages({
                sinceDayUtc: windowSince,
                entityKinds: ['person'],
                limit: topByKindLimit + fetchOverprovision,
              }),
              store.getTopPages({
                sinceDayUtc: windowSince,
                entityKinds: ['place'],
                limit: topByKindLimit + fetchOverprovision,
              }),
              store.getTopPages({
                sinceDayUtc: windowSince,
                entityKinds: ['narrative'],
                limit: topByKindLimit + fetchOverprovision,
              }),
              store.getCacheTotals
                ? store.getCacheTotals({ sinceDayUtc: windowSince })
                : Promise.resolve({ hits: 0, misses: 0, not_modified: 0 }),
            ]);
          }

          const lookupKeys = collectTopRowSlugLookupKeys([
            rawTopAll,
            rawTopPeople,
            rawTopPlaces,
            rawTopNarratives,
          ]);
          const catalog = await resolveSafeEntityCatalogForTopRows(
            serverPorts.repository,
            lookupKeys,
            normalizeHeadRevisionId(rawHeadRevisionId)
          );

          const mapSafeList = (rows: readonly PageVisitTopRow[], maxItems: number): TopVisitedPage[] => {
            const out: TopVisitedPage[] = [];
            for (const row of rows) {
              const safe = resolveTopRowToSafeEntry(row, catalog);
              if (safe) {
                out.push(safe);
                if (out.length >= maxItems) {
                  break;
                }
              }
            }
            return out;
          };

          const payload: AdminObservabilityStatsResponse = AdminObservabilityStatsResponseSchema.parse({
            generated_at: nowIso,
            window: activeWindow,
            privacy_mode: 'aggregate-cookie-free',
            public_badges_enabled: prefs.showPublicBadges,
            bundle_revision: catalog.headRevisionId,
            workers_observability_paired: hasActiveWorkersObservability(serverPorts),
            totals: {
              views_7d: views7d,
              views_30d: views30d,
              views_all_time: viewsAllTime,
            },
            cache: computeCacheSummary(cacheTotals),
            daily_trend: fillDailySeries(todayUtc, trendDays, sparseDaily),
            top_pages: mapSafeList(rawTopAll, topPagesLimit),
            top_by_kind: {
              people: mapSafeList(rawTopPeople, topByKindLimit),
              places: mapSafeList(rawTopPlaces, topByKindLimit),
              narratives: mapSafeList(rawTopNarratives, topByKindLimit),
            },
          });

          return jsonResponse(payload, 200, { 'cache-control': 'no-store' });
        },
      },
      {
        method: 'GET',
        pathPrefix: PAGE_VISIT_STATS_CONFIG_ROUTE,
        minRole: publicEndpointMinRole,
        async handle(ctx): Promise<Response> {
          if (ctx.url.pathname.replace(/\/+$/, '') !== PAGE_VISIT_STATS_CONFIG_ROUTE) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
          }
          const serverPorts = ctx.ports as KinloomServerPorts;
          const prefs = await resolvePersistedPreferences(serverPorts);
          const payload: PublicObservabilityConfigResponse = PublicObservabilityConfigResponseSchema.parse({
            enabled: true,
            public_badges_enabled: prefs.showPublicBadges,
            record_spa_beacons: true,
          });
          return jsonResponse(payload, 200, {
            'cache-control': observabilityReadCacheControl(ctx.mode),
          });
        },
      },
      {
        method: 'POST',
        pathPrefix: PAGE_VISIT_STATS_BEACON_ROUTE,
        minRole: publicEndpointMinRole,
        async handle(ctx): Promise<Response> {
          if (ctx.url.pathname.replace(/\/+$/, '') !== PAGE_VISIT_STATS_BEACON_ROUTE) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route POST ${ctx.url.pathname} was not found.`);
          }
          if (isPrefetchRequest(ctx.request) || isBotUserAgent(ctx.request.headers.get('user-agent'))) {
            return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
          }

          let rawBody: unknown;
          try {
            rawBody = await ctx.request.json();
          } catch {
            throw new KinloomHttpError(400, 'VALIDATION_ERROR', 'Expected JSON body with a path string.');
          }
          const parsedBody = PageVisitBeaconRequestSchema.safeParse(rawBody);
          if (!parsedBody.success) {
            throw new KinloomHttpError(
              400,
              'VALIDATION_ERROR',
              parsedBody.error.issues[0]?.message ?? 'Invalid page visit beacon payload.'
            );
          }

          const candidate = parseVisitRouteCandidate(parsedBody.data.path);
          if (!candidate) {
            return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
          }

          const serverPorts = ctx.ports as KinloomServerPorts;
          const store = resolveStore(options.store, serverPorts, fallbackStore);
          const dayUtc = formatUtcDayBucket(readNowIso(serverPorts));

          if (candidate.kind === 'route') {
            await store.incrementVisit({
              routeKey: candidate.routeKey,
              entityKind: 'route',
              entitySlug: null,
              dayUtc,
            });
            return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
          }

          const safeEntity = await resolveSafeSingleEntity(
            serverPorts.repository,
            candidate.kind,
            candidate.rawSlug
          );
          if (safeEntity) {
            await store.incrementVisit({
              routeKey: buildEntityRouteKey(candidate.kind, safeEntity.slug),
              entityKind: candidate.kind,
              entitySlug: safeEntity.slug,
              dayUtc,
            });
          }

          return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
        },
      },
      {
        method: 'GET',
        pathPrefix: PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE,
        minRole: publicEndpointMinRole,
        async handle(ctx): Promise<Response> {
          if (ctx.url.pathname.replace(/\/+$/, '') !== PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
          }

          const serverPorts = ctx.ports as KinloomServerPorts;
          const prefs = await resolvePersistedPreferences(serverPorts);
          if (!prefs.showPublicBadges) {
            throw new KinloomHttpError(404, 'NOT_FOUND', 'Public page visit counts are disabled.');
          }

          const query = resolvePublicCountQuery(ctx.url);
          if (!query) {
            throw new KinloomHttpError(
              400,
              'VALIDATION_ERROR',
              'Expected query parameters kind (person|place|narrative) and slug, or a valid entity path.'
            );
          }

          const resolved = await resolveSafeSingleEntity(serverPorts.repository, query.kind, query.rawSlug);

          // Living people, living-linked narratives, and unknown slugs all return 404 identically.
          if (!resolved) {
            throw new KinloomHttpError(
              404,
              'NOT_FOUND',
              'Page visit stats are not available for this entity.'
            );
          }

          const routeKey = buildEntityRouteKey(query.kind, resolved.slug);
          const store = resolveStore(options.store, serverPorts, fallbackStore);
          const totalViews = await store.getPageTotalViews(routeKey);

          const body: PublicPageVisitCountResponse = PublicPageVisitCountResponseSchema.parse({
            route_key: routeKey,
            entity_kind: query.kind,
            entity_slug: resolved.slug,
            total_views: totalViews,
          });

          return jsonResponse(body, 200, {
            'cache-control': observabilityReadCacheControl(ctx.mode),
          });
        },
      },
    ],

    onResponse(event: ServerRequestResponseEvent): void | Promise<void> {
      const serverPorts = event.ports;
      const store = resolveStore(options.store, serverPorts, fallbackStore);
      const dayUtc = formatUtcDayBucket(readNowIso(serverPorts));

      const cacheStatus = event.telemetry.cacheStatus;
      const cacheOutcome =
        typeof store.recordCacheEvent === 'function' &&
        (cacheStatus === 'hit' || cacheStatus === 'miss' || cacheStatus === 'not_modified')
          ? cacheStatus
          : null;

      const skipPrivateAnonymous =
        event.mode === 'private' && (!event.principal || event.principal.kind === 'anonymous');

      const recordPage =
        !skipPrivateAnonymous &&
        shouldRecordPageVisit({
          request: event.telemetry.request,
          status: event.status,
          contentType: event.response.headers.get('content-type'),
        });

      const candidate = recordPage
        ? parseVisitRouteCandidate(new URL(event.telemetry.request.url).pathname)
        : null;

      if (!cacheOutcome && !candidate) {
        return;
      }

      const task = (async () => {
        if (cacheOutcome && store.recordCacheEvent) {
          await store.recordCacheEvent({ dayUtc, outcome: cacheOutcome });
        }

        if (!candidate) {
          return;
        }

        if (candidate.kind === 'route') {
          await store.incrementVisit({
            routeKey: candidate.routeKey,
            entityKind: 'route',
            entitySlug: null,
            dayUtc,
          });
          return;
        }

        if (!serverPorts?.repository) {
          return;
        }

        const safeEntity = await resolveSafeSingleEntity(
          serverPorts.repository,
          candidate.kind,
          candidate.rawSlug
        );

        if (!safeEntity) {
          return;
        }

        await store.incrementVisit({
          routeKey: buildEntityRouteKey(candidate.kind, safeEntity.slug),
          entityKind: candidate.kind,
          entitySlug: safeEntity.slug,
          dayUtc,
        });
      })().catch((error: unknown) => {
        try {
          event.reportPluginError?.(PAGE_VISIT_STATS_PLUGIN_ID, error);
        } catch {
          // Isolate reporter failures so visit tracking never affects HTTP responses.
        }
      });

      if (event.waitUntil) {
        event.waitUntil(task);
        return;
      }

      return task;
    },
  };
}
