import {
  type Clock,
  collectLivingNames,
  compileLivingNamePattern,
  type EntityReadStore,
  type InvitePreviewDestination,
  isLivingOnlyNarrative,
  type KinloomSiteConfig,
  type Narrative,
  type Place,
  parseEntityPayload,
  type RawPerson,
  resolveEffectiveLiving,
  scrubLivingNames,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import type { KinloomServerPlugin, KinloomServerPorts } from './pluginLifecycle.js';

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

async function lookupActiveEntity<T>(
  repository: Pick<EntityReadStore, 'getEntity'> & Partial<Pick<EntityReadStore, 'getEntityBySlug'>>,
  entityType: 'person' | 'place' | 'narrative',
  idOrSlug: string,
  parse: (payload: unknown) => T
): Promise<T | null> {
  try {
    if (repository.getEntityBySlug) {
      const bySlug = await repository.getEntityBySlug(entityType, idOrSlug);
      if (bySlug && !bySlug.deleted_at) {
        return parse(bySlug.data);
      }
      return null;
    }
    const byId = await repository.getEntity(entityType, idOrSlug);
    if (byId && !byId.deleted_at) {
      return parse(storedRecordToEntityPayload(byId));
    }
  } catch {
    return null;
  }
  return null;
}

interface LivingNamePatternStoreCache {
  headRevisionId: number;
  entries: Map<string, RegExp | null>;
}

const MAX_LIVING_PATTERN_ENTRIES_PER_STORE = 16;
const livingNamePatternCaches = new WeakMap<object, LivingNamePatternStoreCache>();

export type LivingNamePatternStore = Pick<EntityReadStore, 'getEntity'> &
  Partial<Pick<EntityReadStore, 'getEntitiesBatch' | 'getLivingPersonIds' | 'getHeadRevisionId'>>;

/**
 * Compiles a living-person name pattern from the repository's effective living person IDs
 * so unauthenticated preview titles and OG text never leak living relatives' names.
 *
 * Caches the compiled `RegExp` per store instance keyed by
 * `(headRevisionId, referenceYear, privacyKey, livingIdsKey)` whenever `getHeadRevisionId`
 * returns a positive revision ID (`> 0`). Bypasses the cache when `headRevisionId <= 0` or
 * `getHeadRevisionId` is unavailable so every mutation invalidates the pattern immediately.
 */
export async function compileLivingNamePatternFromStore(
  repository: LivingNamePatternStore,
  siteConfig: KinloomSiteConfig,
  referenceYear: number,
  precomputedLivingIds?: ReadonlySet<string>
): Promise<RegExp | null> {
  const [livingIds, rawHeadRev] = await Promise.all([
    precomputedLivingIds !== undefined
      ? Promise.resolve(precomputedLivingIds)
      : repository.getLivingPersonIds
        ? repository.getLivingPersonIds()
        : Promise.resolve(new Set<string>()),
    typeof repository.getHeadRevisionId === 'function' ? repository.getHeadRevisionId() : Promise.resolve(0),
  ]);
  if (livingIds.size === 0) {
    return null;
  }

  const headRevisionId = Number(rawHeadRev);
  const canUseCache = Number.isFinite(headRevisionId) && headRevisionId > 0;
  let cacheKey: string | null = null;
  if (canUseCache) {
    const privacyKey = JSON.stringify(siteConfig.privacy ?? null);
    const livingIdsKey = [...livingIds].sort().join('\0');
    cacheKey = `${headRevisionId}\0${referenceYear}\0${privacyKey}\0${livingIdsKey}`;
    const storeCache = livingNamePatternCaches.get(repository);
    if (storeCache && storeCache.headRevisionId === headRevisionId && storeCache.entries.has(cacheKey)) {
      const cached = storeCache.entries.get(cacheKey) ?? null;
      if (cached) {
        cached.lastIndex = 0;
      }
      return cached;
    }
  }

  const ids = [...livingIds];
  const livingPeople: RawPerson[] = [];
  if (repository.getEntitiesBatch) {
    const rows = await repository.getEntitiesBatch(
      ids.map((entityId) => ({ entityType: 'person' as const, entityId }))
    );
    for (const record of rows.values()) {
      if (record && !record.deleted_at) {
        try {
          livingPeople.push(parseEntityPayload('person', storedRecordToEntityPayload(record)));
        } catch {
          // Ignore malformed person rows; fail-closed ID checks still apply.
        }
      }
    }
  } else {
    const records = await Promise.all(ids.map((id) => repository.getEntity('person', id)));
    for (const record of records) {
      if (record && !record.deleted_at) {
        try {
          livingPeople.push(parseEntityPayload('person', storedRecordToEntityPayload(record)));
        } catch {
          // Ignore malformed person rows; fail-closed ID checks still apply.
        }
      }
    }
  }

  let compiled: RegExp | null = null;
  if (livingPeople.length > 0) {
    const effectiveLivingPeople = livingPeople.map((person) => ({
      ...person,
      is_living:
        resolveEffectiveLiving(person, siteConfig.privacy, referenceYear) || livingIds.has(person.id),
    }));
    const livingNames = collectLivingNames(effectiveLivingPeople);
    compiled = compileLivingNamePattern(livingNames);
  }

  if (canUseCache && cacheKey !== null) {
    let storeCache = livingNamePatternCaches.get(repository);
    if (!storeCache || storeCache.headRevisionId !== headRevisionId) {
      storeCache = { headRevisionId, entries: new Map() };
      livingNamePatternCaches.set(repository, storeCache);
    }
    if (
      !storeCache.entries.has(cacheKey) &&
      storeCache.entries.size >= MAX_LIVING_PATTERN_ENTRIES_PER_STORE
    ) {
      const oldestKey = storeCache.entries.keys().next().value;
      if (oldestKey !== undefined) {
        storeCache.entries.delete(oldestKey);
      }
    }
    storeCache.entries.set(cacheKey, compiled);
  }

  return compiled;
}

function containsLivingPersonName(text: string, livingPattern: RegExp | null): boolean {
  if (!livingPattern) {
    return false;
  }
  return scrubLivingNames(text, livingPattern) !== text;
}

function formatFamilyBookTitle(siteConfig: KinloomSiteConfig): string {
  const familyName = siteConfig.site.familyName.trim();
  if (!familyName) {
    return 'Family Book';
  }
  return /family$/i.test(familyName) ? `${familyName} Book` : `${familyName} Family Book`;
}

/**
 * Resolves redacted destination preview metadata for an active invite token's sanitized `next` path.
 *
 * Living-person privacy invariant (pre-filtered before returning):
 * - Never returns a living person's name, birth details, or raw URL slug.
 * - Redacts stories linked to any living person (`subject_person_id` or `person_ids`) or naming a living person.
 * - Redacts recipes attributed to a living person or naming a living person.
 * - Fails closed to `null` for unknown routes, missing/deleted records, or plugin errors.
 */
export async function resolveInvitePreviewDestination(params: {
  readonly nextPath: string;
  readonly repository: Pick<
    EntityReadStore,
    'getEntity' | 'getEntityBySlug' | 'getEntitiesBatch' | 'getLivingPersonIds'
  > &
    Partial<Pick<EntityReadStore, 'getHeadRevisionId'>>;
  readonly clock: Clock;
  readonly siteConfig: KinloomSiteConfig;
  readonly plugins: readonly KinloomServerPlugin[];
  readonly ports: KinloomServerPorts;
}): Promise<InvitePreviewDestination | null> {
  const { nextPath, repository, clock, siteConfig, plugins, ports } = params;
  if (!nextPath || nextPath === '/') {
    return null;
  }

  let pathname: string;
  try {
    pathname = new URL(nextPath, 'https://kinloom.local').pathname;
  } catch {
    return null;
  }

  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    return null;
  }

  const [first, second] = segments;
  const referenceYear = siteConfig.privacy.referenceYear ?? clock.currentYear();

  if (segments.length === 2 && first === 'person' && second) {
    const slug = safeDecodeSegment(second);
    if (!slug) {
      return null;
    }
    const [person, livingIds] = await Promise.all([
      lookupActiveEntity<RawPerson>(repository, 'person', slug, (payload) =>
        parseEntityPayload('person', payload)
      ),
      repository.getLivingPersonIds(),
    ]);
    if (!person) {
      return null;
    }
    if (livingIds.has(person.id) || resolveEffectiveLiving(person, siteConfig.privacy, referenceYear)) {
      return null;
    }
    const title = person.full_name.trim();
    return title ? { kind: 'person', title } : null;
  }

  if (segments.length === 2 && (first === 'story' || first === 'stories') && second) {
    const slug = safeDecodeSegment(second);
    if (!slug) {
      return null;
    }
    const [narrative, livingIds] = await Promise.all([
      lookupActiveEntity<Narrative>(repository, 'narrative', slug, (payload) =>
        parseEntityPayload('narrative', payload)
      ),
      repository.getLivingPersonIds(),
    ]);
    if (!narrative) {
      return null;
    }
    if (
      (narrative.subject_person_id && livingIds.has(narrative.subject_person_id)) ||
      isLivingOnlyNarrative(narrative, livingIds) ||
      narrative.person_ids.some((pid) => livingIds.has(pid))
    ) {
      return null;
    }
    const title = narrative.title.trim();
    if (!title) {
      return null;
    }
    const livingPattern = await compileLivingNamePatternFromStore(
      repository,
      siteConfig,
      referenceYear,
      livingIds
    );
    if (containsLivingPersonName(title, livingPattern)) {
      return null;
    }
    return { kind: 'story', title };
  }

  if (segments.length === 2 && first === 'place' && second) {
    const slug = safeDecodeSegment(second);
    if (!slug) {
      return null;
    }
    const [place, livingPattern] = await Promise.all([
      lookupActiveEntity<Place>(repository, 'place', slug, (payload) => parseEntityPayload('place', payload)),
      compileLivingNamePatternFromStore(repository, siteConfig, referenceYear),
    ]);
    if (!place) {
      return null;
    }
    const title = (place.full_name || place.name).trim();
    if (!title) {
      return null;
    }
    if (containsLivingPersonName(title, livingPattern)) {
      return null;
    }
    return { kind: 'place', title };
  }

  if (first === 'books') {
    return { kind: 'book', title: formatFamilyBookTitle(siteConfig) };
  }

  if (segments.length === 2 && first === 'recipes' && second) {
    const slug = safeDecodeSegment(second);
    if (!slug) {
      return null;
    }
    const ogPlugins = plugins.filter((plugin) => typeof plugin.resolveOgContent === 'function');
    if (ogPlugins.length === 0) {
      return null;
    }
    const livingIds = await repository.getLivingPersonIds();
    const livingPattern =
      livingIds.size > 0
        ? await compileLivingNamePatternFromStore(repository, siteConfig, referenceYear, livingIds)
        : null;
    for (const plugin of ogPlugins) {
      try {
        const pluginDb =
          ports.pluginDatabaseFactory && plugin.databaseNamespace
            ? ports.pluginDatabaseFactory.forPlugin(plugin.id, plugin.databaseNamespace)
            : undefined;
        const result = await plugin.resolveOgContent?.({
          kind: 'recipe',
          slug,
          ports,
          siteConfig,
          mode: 'private',
          clock,
          pluginDb,
          livingPersonIds: livingIds,
          livingNamePattern: livingPattern,
        });
        if (!result || result.attributedPersonRedacted) {
          continue;
        }
        const title = result.title.trim();
        if (!title || containsLivingPersonName(title, livingPattern)) {
          return null;
        }
        return { kind: 'recipe', title };
      } catch {
        // Fail closed on plugin lookup errors.
      }
    }
  }

  return null;
}
