import {
  type ArchiveBundle,
  type CachedBundleObject,
  CHANGE_KIND_DIGEST_SECTIONS,
  type CompiledWeeklyDigest,
  compileArchive,
  DIGEST_SECTION_KINDS,
  type DigestSection,
  extractCollectionsFromEntityRows,
  formatDigestDateRange,
  type KinloomServerPorts,
  type KinloomSiteConfig,
  type LivingTextGuard,
  type MediaItem,
  type Narrative,
  type NonKinshipEntityType,
  type RawEvent,
  type RawPerson,
  type RevisionBatchMeta,
  type RevisionId,
} from '@kinloom/core';
import { extractUpcomingMilestonesFast } from '../../services/calendarFastPath.js';
import { buildLivingTextGuardFast, compileWeeklyDigestFast } from '../../services/digestFastPath.js';
import { loadActiveFeedEntities, resolveFeedReferenceYear } from '../../services/feedHelpers.js';
import { loadRecentRecipesForDigest, type RecipesRepository } from '../recipes/digestFeed.js';
import {
  DISPLAY_NAME_PLACEHOLDER,
  renderWeeklyDigestEmail,
  UNSUBSCRIBE_URL_PLACEHOLDER,
} from './emailTemplate.js';
import {
  loadWeeklyDigestSettings,
  type WeeklyDigestSettings,
  type WeeklyDigestSettingsOptions,
} from './pluginSettings.js';
import type { WeeklyDigestStore } from './store.js';

const DIGEST_ACTIVE_ENTITY_TYPES: readonly NonKinshipEntityType[] = [
  'person',
  'event',
  'place',
  'source',
  'media',
  'narrative',
];

const DIGEST_QUIET_ENTITY_TYPES: readonly NonKinshipEntityType[] = ['person', 'event'];

export interface CachedDigestArchiveContext {
  readonly headRevisionId: RevisionId;
  readonly referenceYear: number;
  readonly configKey: string;
  readonly publicBundle: ArchiveBundle;
  readonly rawPeople: readonly RawPerson[];
  readonly rawEvents: readonly RawEvent[];
  readonly rawNarratives: readonly Narrative[];
  readonly rawMedia: readonly MediaItem[];
  readonly livingGuard: LivingTextGuard;
}

export interface CachedQuietWeekMilestoneContext {
  readonly headRevisionId: RevisionId;
  readonly referenceYear: number;
  readonly configKey: string;
  readonly rawPeople: readonly RawPerson[];
  readonly rawEvents: readonly RawEvent[];
  readonly livingGuard: LivingTextGuard;
}

export interface DigestRevisionCacheSlot {
  digest: CachedDigestArchiveContext | null;
  quiet: CachedQuietWeekMilestoneContext | null;
}

export type DigestRevisionCache = WeakMap<object, DigestRevisionCacheSlot>;

export function createDigestRevisionCache(): DigestRevisionCache {
  return new WeakMap<object, DigestRevisionCacheSlot>();
}

function resolveDigestCacheKey(repository: object): object {
  const candidate = repository as { readonly getCacheIdentity?: (() => object) | undefined };
  if (typeof candidate.getCacheIdentity === 'function') {
    const identity = candidate.getCacheIdentity();
    if (typeof identity === 'object' && identity !== null) {
      return identity;
    }
  }
  return repository;
}

function getDigestCacheSlot(cache: DigestRevisionCache, repository: object): DigestRevisionCacheSlot {
  const cacheKey = resolveDigestCacheKey(repository);
  let slot = cache.get(cacheKey);
  if (!slot) {
    slot = { digest: null, quiet: null };
    cache.set(cacheKey, slot);
  }
  return slot;
}

function buildDigestConfigKey(siteConfig: KinloomSiteConfig): string {
  return JSON.stringify({
    privacy: siteConfig.privacy,
    site: siteConfig.site,
    branches: siteConfig.branches,
  });
}

function isUsablePublicArchiveBundle(value: unknown): value is ArchiveBundle {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<ArchiveBundle>;
  return (
    candidate.meta?.build_mode === 'public' &&
    Array.isArray(candidate.people) &&
    Array.isArray(candidate.events) &&
    Array.isArray(candidate.places) &&
    Array.isArray(candidate.sources)
  );
}

/**
 * Attempts to read a fresh `'public'`-mode {@link ArchiveBundle} from `ports.bundleCache`
 * matching `expectedRevisionId`.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered):
 * - Fail-closed guard: strictly requires `parsed.meta.build_mode === 'public'`. On `'private'`
 *   archives where `ports.bundleCache` stores a `'private'`-mode bundle, this helper returns
 *   `null` so the caller compiles a `'public'`-mode bundle instead.
 */
export async function tryLoadFreshPublicBundle(
  bundleCache: KinloomServerPorts['bundleCache'] | undefined,
  expectedRevisionId: RevisionId
): Promise<{ readonly revisionId: RevisionId; readonly bundle: ArchiveBundle } | null> {
  if (!bundleCache) {
    return null;
  }
  try {
    let cached:
      | { status: 'not_modified'; etag: string }
      | { status: 'hit'; object: CachedBundleObject }
      | { status: 'miss' } = { status: 'miss' };

    if (bundleCache.hasWarmMemo?.() && typeof bundleCache.getCachedFromMemo === 'function') {
      const memoResult = bundleCache.getCachedFromMemo(null, expectedRevisionId);
      if (memoResult.status !== 'miss') {
        cached = memoResult;
      } else if (typeof bundleCache.getCached === 'function') {
        cached = await bundleCache.getCached(null);
      }
    } else if (typeof bundleCache.getCached === 'function') {
      cached = await bundleCache.getCached(null);
    }

    if (cached.status !== 'hit') {
      return null;
    }

    if (cached.object.revision_id !== expectedRevisionId) {
      if (typeof cached.object.body !== 'string') {
        await cached.object.body.cancel().catch(() => undefined);
      }
      return null;
    }

    let parsed: unknown;
    if (cached.object.parsedBundle !== undefined) {
      parsed = cached.object.parsedBundle;
      if (typeof cached.object.body !== 'string') {
        await cached.object.body.cancel().catch(() => undefined);
      }
    } else if (typeof cached.object.body === 'string') {
      parsed = JSON.parse(cached.object.body);
    } else {
      parsed = await new Response(cached.object.body).json();
    }

    if (!isUsablePublicArchiveBundle(parsed)) {
      return null;
    }

    return {
      revisionId: cached.object.revision_id,
      bundle: parsed,
    };
  } catch {
    return null;
  }
}

export function buildEmptyWeeklyDigest(
  siteConfig: KinloomSiteConfig,
  windowStart: string,
  windowEnd: string
): CompiledWeeklyDigest {
  const dateRange = formatDigestDateRange(windowStart, windowEnd);
  const safeStaticSubject = `Weekly Archive Updates — ${dateRange}`;
  const sections: DigestSection[] = DIGEST_SECTION_KINDS.map((kind) => ({
    kind,
    heading: CHANGE_KIND_DIGEST_SECTIONS[kind] as string,
    bullets: [],
    totalCount: 0,
    overflowCount: 0,
    overflowLabel: null,
    overflowPath: null,
  }));

  return {
    subject: safeStaticSubject,
    subjectFallbackUsed: siteConfig.site.title.trim().length > 0,
    dateRange,
    windowStart,
    windowEnd,
    isEmpty: true,
    totalSubstantiveItems: 0,
    totalVisibleBullets: 0,
    sections,
    includedBatchIds: [],
    excluded_summary: {
      privacy: 0,
      system_seed: 0,
      chore: 0,
      reverted: 0,
      create_delete_cancelled: 0,
      previously_included: 0,
      unreviewed_agent: 0,
      outside_window: 0,
    },
    excluded_items: [],
    held_unreviewed_batches: [],
    duplicate_event_warnings: [],
    upcomingMilestones: [],
  };
}

async function loadQuietWeekMilestoneContext(
  cache: DigestRevisionCache,
  ports: KinloomServerPorts,
  siteConfig: KinloomSiteConfig,
  referenceYear: number
): Promise<CachedQuietWeekMilestoneContext> {
  const slot = getDigestCacheSlot(cache, ports.repository);
  const configKey = buildDigestConfigKey(siteConfig);
  const headRevisionId = await ports.repository.getHeadRevisionId();
  if (
    slot.digest !== null &&
    slot.digest.headRevisionId === headRevisionId &&
    slot.digest.referenceYear === referenceYear &&
    slot.digest.configKey === configKey
  ) {
    return {
      headRevisionId: slot.digest.headRevisionId,
      referenceYear: slot.digest.referenceYear,
      configKey: slot.digest.configKey,
      rawPeople: slot.digest.rawPeople,
      rawEvents: slot.digest.rawEvents,
      livingGuard: slot.digest.livingGuard,
    };
  }
  if (
    slot.quiet !== null &&
    slot.quiet.headRevisionId === headRevisionId &&
    slot.quiet.referenceYear === referenceYear &&
    slot.quiet.configKey === configKey
  ) {
    return slot.quiet;
  }

  // Execute independently per request; never share I/O Promises across requests (Cloudflare Error 1101).
  const loaded = await loadActiveFeedEntities(ports.repository, DIGEST_QUIET_ENTITY_TYPES);
  const collections = extractCollectionsFromEntityRows(loaded.entities, DIGEST_QUIET_ENTITY_TYPES);
  const livingGuard = buildLivingTextGuardFast({
    rawPeople: collections.people,
    privacy: siteConfig.privacy,
    referenceYear,
  });
  const entry: CachedQuietWeekMilestoneContext = {
    headRevisionId: loaded.head_revision_id,
    referenceYear,
    configKey,
    rawPeople: collections.people,
    rawEvents: collections.events,
    livingGuard,
  };
  if (
    slot.quiet === null ||
    slot.quiet.configKey !== configKey ||
    slot.quiet.referenceYear !== referenceYear ||
    entry.headRevisionId >= slot.quiet.headRevisionId
  ) {
    slot.quiet = entry;
  }
  return entry;
}

async function loadActiveDigestContext(
  cache: DigestRevisionCache,
  ports: KinloomServerPorts,
  siteConfig: KinloomSiteConfig,
  referenceYear: number
): Promise<CachedDigestArchiveContext> {
  const slot = getDigestCacheSlot(cache, ports.repository);
  const configKey = buildDigestConfigKey(siteConfig);
  const headRevisionId = await ports.repository.getHeadRevisionId();
  if (
    slot.digest !== null &&
    slot.digest.headRevisionId === headRevisionId &&
    slot.digest.referenceYear === referenceYear &&
    slot.digest.configKey === configKey
  ) {
    return slot.digest;
  }

  // Execute independently per request; never share I/O Promises across requests (Cloudflare Error 1101).
  const [loaded, cachedPublic] = await Promise.all([
    loadActiveFeedEntities(ports.repository, DIGEST_ACTIVE_ENTITY_TYPES),
    tryLoadFreshPublicBundle(ports.bundleCache, headRevisionId),
  ]);
  const collections = extractCollectionsFromEntityRows(loaded.entities, DIGEST_ACTIVE_ENTITY_TYPES);

  // Fail-closed: ALWAYS use a 'public'-mode ArchiveBundle matching loaded.head_revision_id.
  const publicBundle =
    cachedPublic !== null && cachedPublic.revisionId === loaded.head_revision_id
      ? cachedPublic.bundle
      : compileArchive({
          mode: 'public',
          referenceYear,
          siteConfig,
          people: collections.people,
          events: collections.events,
          places: collections.places,
          sources: collections.sources,
          media: collections.media,
          narratives: collections.narratives,
          kinship: [],
        }).bundle;

  const livingGuard = buildLivingTextGuardFast({
    rawPeople: collections.people,
    privacy: siteConfig.privacy,
    referenceYear,
  });

  const entry: CachedDigestArchiveContext = {
    headRevisionId: loaded.head_revision_id,
    referenceYear,
    configKey,
    publicBundle,
    rawPeople: collections.people,
    rawEvents: collections.events,
    rawNarratives: collections.narratives,
    rawMedia: collections.media,
    livingGuard,
  };

  if (
    slot.digest === null ||
    slot.digest.configKey !== configKey ||
    slot.digest.referenceYear !== referenceYear ||
    entry.headRevisionId >= slot.digest.headRevisionId
  ) {
    slot.digest = entry;
    if (
      slot.quiet !== null &&
      (slot.quiet.configKey !== configKey ||
        slot.quiet.referenceYear !== referenceYear ||
        slot.quiet.headRevisionId <= entry.headRevisionId)
    ) {
      slot.quiet = null;
    }
  }
  return entry;
}

export function buildQuietWeekDigest(
  siteConfig: KinloomSiteConfig,
  windowStart: string,
  windowEnd: string,
  referenceYear: number,
  quietContext: CachedQuietWeekMilestoneContext
): CompiledWeeklyDigest {
  const base = buildEmptyWeeklyDigest(siteConfig, windowStart, windowEnd);
  const siteTitle = siteConfig.site.title.trim();
  const rawSubject = siteTitle.length > 0 ? `${siteTitle} Weekly Updates — ${base.dateRange}` : base.subject;
  const subjectFallbackUsed = quietContext.livingGuard.matches(rawSubject);
  const subject = subjectFallbackUsed ? base.subject : rawSubject;

  const parsedWindowEndMs = Date.parse(windowEnd);
  const upcomingMilestones = Number.isFinite(parsedWindowEndMs)
    ? extractUpcomingMilestonesFast({
        people: quietContext.rawPeople,
        events: quietContext.rawEvents,
        privacy: siteConfig.privacy,
        referenceYear,
        fromDate: new Date(parsedWindowEndMs),
        windowDays: 14,
      })
    : [];

  return {
    ...base,
    subject,
    subjectFallbackUsed,
    upcomingMilestones,
  };
}

export interface DigestCompilerDeps {
  readonly cache: DigestRevisionCache;
  readonly settingsOptions: WeeklyDigestSettingsOptions;
  readonly siteOrigin?: string | undefined;
  readonly recipesRepository?: RecipesRepository | undefined;
}

/**
 * Compiles and renders a live weekly digest for the requested revision window.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered):
 * - Revision-cached loaders read raw, unfiltered entity rows via `loadActiveFeedEntities`
 *   so `buildLivingTextGuardFast`, `extractUpcomingMilestonesFast`, and `compileWeeklyDigestFast`
 *   have complete living-person visibility before redaction.
 * - Digest compilation always passes a `'public'`-mode `ArchiveBundle` (reusing `ports.bundleCache`
 *   only when `meta.build_mode === 'public'` and the revision matches) plus raw collections so
 *   living-person records are withheld fail-closed on both `'private'` and `'public'` archives.
 */
export async function compileLiveDigest(
  deps: DigestCompilerDeps,
  ports: KinloomServerPorts,
  siteConfig: KinloomSiteConfig,
  mode: 'private' | 'public',
  store: WeeklyDigestStore,
  params: {
    readonly windowStart: string;
    readonly windowEnd: string;
    readonly triggerKind: 'scheduled' | 'manual' | 'manual_force';
    readonly skipCompileWhenNoRevisions?: boolean;
    readonly settings?: WeeklyDigestSettings;
  }
) {
  const settings = params.settings ?? (await loadWeeklyDigestSettings(deps.settingsOptions, ports));
  const listed = await ports.repository.listRevisions({
    from: params.windowStart,
    to: params.windowEnd,
    limit: 500,
  });

  if (listed.items.length === 0 && params.skipCompileWhenNoRevisions) {
    const digest = buildEmptyWeeklyDigest(siteConfig, params.windowStart, params.windowEnd);
    return {
      digest,
      rendered: {
        subject: digest.subject,
        html: '',
        text: '',
        htmlBytes: 0,
        trimmedCount: 0,
      },
      settings,
    };
  }

  const referenceYear = resolveFeedReferenceYear(siteConfig, ports.clock);
  const siteOrigin = deps.siteOrigin ?? 'https://archive.example.org';

  const recentRecipes = await loadRecentRecipesForDigest({
    recipesRepository: deps.recipesRepository,
    pluginDatabaseFactory: ports.pluginDatabaseFactory,
    windowStart: params.windowStart,
    windowEnd: params.windowEnd,
  });

  if (listed.items.length === 0 && recentRecipes.length === 0) {
    const quietContext = await loadQuietWeekMilestoneContext(deps.cache, ports, siteConfig, referenceYear);
    const digest = buildQuietWeekDigest(
      siteConfig,
      params.windowStart,
      params.windowEnd,
      referenceYear,
      quietContext
    );
    const rendered = renderWeeklyDigestEmail(digest, {
      siteTitle: siteConfig.site.title,
      siteOrigin,
      archiveMode: mode,
      displayName: DISPLAY_NAME_PLACEHOLDER,
      unsubscribeUrl: UNSUBSCRIBE_URL_PLACEHOLDER,
      replyToEmail: settings.replyToEmail,
    });
    return { digest, rendered, settings };
  }

  const context = await loadActiveDigestContext(deps.cache, ports, siteConfig, referenceYear);

  const batchIds = [
    ...new Set(listed.items.map((r) => r.batch_id).filter((id): id is string => Boolean(id))),
  ];
  const [batchesMap, previouslyIncludedBatchIds] = await Promise.all([
    ports.repository.listRevisionBatchesByIds && batchIds.length > 0
      ? ports.repository.listRevisionBatchesByIds(batchIds)
      : Promise.resolve(new Map<string, RevisionBatchMeta>()),
    store.listIncludedBatchIds(batchIds),
  ]);

  const digest = compileWeeklyDigestFast({
    publicBundle: context.publicBundle,
    rawPeople: context.rawPeople,
    rawEvents: context.rawEvents,
    rawNarratives: context.rawNarratives,
    rawMedia: context.rawMedia,
    livingGuard: context.livingGuard,
    siteConfig,
    referenceYear,
    revisions: listed.items,
    batchesById: batchesMap,
    windowStart: params.windowStart,
    windowEnd: params.windowEnd,
    triggerKind: params.triggerKind,
    agentBatchPolicy: settings.agentBatchPolicy,
    previouslyIncludedBatchIds,
    ...(recentRecipes.length > 0 ? { recentRecipes } : {}),
  });

  const rendered = renderWeeklyDigestEmail(digest, {
    siteTitle: siteConfig.site.title,
    siteOrigin,
    archiveMode: mode,
    displayName: DISPLAY_NAME_PLACEHOLDER,
    unsubscribeUrl: UNSUBSCRIBE_URL_PLACEHOLDER,
    replyToEmail: settings.replyToEmail,
  });

  return { digest, rendered, settings };
}
