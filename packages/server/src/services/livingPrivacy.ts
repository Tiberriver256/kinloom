import {
  collectLivingNames,
  compileLivingNamePattern,
  type EntityReadStore,
  type KinloomSiteConfig,
  parseEntityPayload,
  type RawPerson,
  resolveEffectiveLiving,
  storedRecordToEntityPayload,
} from '@kinloom/core';

interface LivingNamePatternStoreCache {
  headRevisionId: number;
  entries: Map<string, RegExp | null>;
}

const MAX_LIVING_PATTERN_ENTRIES_PER_STORE = 16;
const livingNamePatternCaches = new WeakMap<object, LivingNamePatternStoreCache>();

export type LivingNamePatternStore = Pick<EntityReadStore, 'getEntity'> &
  Partial<
    Pick<
      EntityReadStore,
      'getEntitiesBatch' | 'getLivingPersonIds' | 'getHeadRevisionId' | 'getCacheIdentity'
    >
  >;

function resolveLivingPatternCacheKey(repository: LivingNamePatternStore): object {
  if (typeof repository.getCacheIdentity === 'function') {
    const identity = repository.getCacheIdentity();
    if (typeof identity === 'object' && identity !== null) {
      return identity;
    }
  }
  return repository;
}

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
  const cacheIdentity = canUseCache ? resolveLivingPatternCacheKey(repository) : repository;
  let cacheKey: string | null = null;
  if (canUseCache) {
    const privacyKey = JSON.stringify(siteConfig.privacy ?? null);
    const livingIdsKey = [...livingIds].sort().join('\0');
    cacheKey = `${headRevisionId}\0${referenceYear}\0${privacyKey}\0${livingIdsKey}`;
    const storeCache = livingNamePatternCaches.get(cacheIdentity);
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
    let storeCache = livingNamePatternCaches.get(cacheIdentity);
    if (!storeCache || storeCache.headRevisionId !== headRevisionId) {
      storeCache = { headRevisionId, entries: new Map() };
      livingNamePatternCaches.set(cacheIdentity, storeCache);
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
