import { collectLivingEventMediaUrls, getMediaPersonIds, safeParseEntityPayload } from '@kinloom/core';
import { normalizeVignetteCandidateKeys } from '../services/ogImageHelpers.js';
import type { OgEntityStore } from './ogContentResolvers.js';

export type LivingMediaUrlChecker = (url: string, candidateKeys?: readonly string[]) => Promise<boolean>;

/**
 * Loads normalized media keys referenced by any living person (portraits, living-linked media
 * items, or events involving a living participant) from the entity store.
 *
 * Living-person privacy state (pre-filtered): reads raw entity rows and extracts every media key
 * that must be excluded from public/Open Graph previews for the supplied `livingIds`.
 */
export async function loadLivingLinkedMediaKeySet(
  repository: OgEntityStore,
  livingIds: ReadonlySet<string>
): Promise<ReadonlySet<string>> {
  if (livingIds.size === 0) {
    return new Set<string>();
  }
  const loaded =
    typeof repository.loadActiveEntitiesByTypes === 'function'
      ? await repository.loadActiveEntitiesByTypes(['person', 'media', 'event'])
      : typeof repository.loadActiveSnapshot === 'function'
        ? await repository.loadActiveSnapshot()
        : null;
  if (!loaded) {
    return new Set<string>();
  }

  const blocked = new Set<string>();
  const addBlockedPaths = (rawPaths: readonly (string | null | undefined)[]): void => {
    for (const rawPath of rawPaths) {
      const keys = normalizeVignetteCandidateKeys(rawPath);
      if (keys) {
        for (const key of keys) {
          blocked.add(key);
        }
      }
    }
  };

  for (const row of loaded.entities) {
    if (row.deleted_at !== null) {
      continue;
    }
    if (row.entity_type === 'person' && livingIds.has(row.entity_id)) {
      const portraitUrl = typeof row.data['portrait_url'] === 'string' ? row.data['portrait_url'] : null;
      const thumbUrl = typeof row.data['thumb_url'] === 'string' ? row.data['thumb_url'] : null;
      addBlockedPaths([portraitUrl, thumbUrl]);
      continue;
    }
    if (row.entity_type === 'event') {
      addBlockedPaths(collectLivingEventMediaUrls(row.data, livingIds));
      continue;
    }
    if (row.entity_type !== 'media') {
      continue;
    }
    const parsed = safeParseEntityPayload('media', row.data);
    if (!parsed.success) {
      continue;
    }
    if (!getMediaPersonIds(parsed.data).some((pid) => livingIds.has(pid))) {
      continue;
    }
    addBlockedPaths([parsed.data.file, parsed.data.thumb_file, parsed.data.poster_url]);
  }
  return blocked;
}

/**
 * Creates a reusable three-tier living-media URL checker for Open Graph privacy filtering:
 * 1. `repository.isMediaUrlLinkedToLiving(url)` (invoked even when `livingIds` is empty or `null`).
 * 2. `repository.isMediaUrlLinkedToLivingPerson(url, livingIds)` (when `livingIds` is non-empty).
 * 3. Lazy, cached {@link loadLivingLinkedMediaKeySet} scan (when `livingIds` is non-empty).
 *
 * Living-person privacy state (pre-filtered): callers control fail-open vs fail-closed behavior
 * when `repository.getLivingPersonIds` is absent or `livingIds` is empty.
 */
export function createLivingMediaUrlChecker(
  repository: OgEntityStore,
  livingIds: ReadonlySet<string> | null
): LivingMediaUrlChecker {
  let cachedBlockedKeys: ReadonlySet<string> | null = null;

  return async (url: string, candidateKeys?: readonly string[]): Promise<boolean> => {
    if (typeof repository.isMediaUrlLinkedToLiving === 'function') {
      return repository.isMediaUrlLinkedToLiving(url);
    }
    if (!livingIds || livingIds.size === 0) {
      return false;
    }
    if (typeof repository.isMediaUrlLinkedToLivingPerson === 'function') {
      return repository.isMediaUrlLinkedToLivingPerson(url, livingIds);
    }
    if (cachedBlockedKeys === null) {
      cachedBlockedKeys = await loadLivingLinkedMediaKeySet(repository, livingIds);
    }
    const keys = candidateKeys ?? normalizeVignetteCandidateKeys(url);
    return keys?.some((key) => cachedBlockedKeys?.has(key) === true) === true;
  };
}
