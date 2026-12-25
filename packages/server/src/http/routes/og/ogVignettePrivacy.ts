import {
  type AssetHandler,
  collectLivingEventMediaUrls,
  getMediaPersonIds,
  isOgPersonRedacted,
  isSafeSameOriginRelativePath,
  type KinloomSiteConfig,
  type MediaItem,
  type MediaStore,
  type OgStoryMetadataInput,
  type RawPerson,
  safeParseEntityPayload,
} from '@kinloom/core';
import {
  MAX_OG_VIGNETTE_BYTES,
  normalizeVignetteCandidateKeys,
  resolveAssetVignetteDataUri,
  resolveFirstValidVignetteFromCandidates,
} from '../../../services/ogImageHelpers.js';
import type { OgEntityStore } from '../../ogContentResolvers.js';

export async function listSafePortraitMediaForDeceasedPerson(
  personId: string,
  repository: OgEntityStore
): Promise<readonly MediaItem[]> {
  let rawMedia: readonly MediaItem[] = [];
  if (typeof repository.listPortraitMediaForPerson === 'function') {
    rawMedia = await repository.listPortraitMediaForPerson(personId);
  } else if (typeof repository.loadActiveSnapshot === 'function') {
    const snapshot = await repository.loadActiveSnapshot();
    const matched: MediaItem[] = [];
    for (const row of snapshot.entities) {
      if (row.entity_type !== 'media' || row.deleted_at !== null) {
        continue;
      }
      const parsed = safeParseEntityPayload('media', row.data);
      if (
        parsed.success &&
        parsed.data.kind === 'portrait' &&
        getMediaPersonIds(parsed.data).includes(personId)
      ) {
        matched.push(parsed.data);
      }
    }
    rawMedia = matched;
  }

  if (rawMedia.length === 0) {
    return [];
  }

  if (typeof repository.getLivingPersonIds !== 'function') {
    return [];
  }
  const livingIds = await repository.getLivingPersonIds();
  if (livingIds.size === 0) {
    return rawMedia;
  }

  const blockedKeys = await loadLivingLinkedMediaKeySet(repository, livingIds);
  return rawMedia.filter((item) => {
    if (getMediaPersonIds(item).some((pid) => livingIds.has(pid))) {
      return false;
    }
    for (const candidate of [item.thumb_file, item.file, item.poster_url]) {
      const keys = normalizeVignetteCandidateKeys(candidate);
      if (keys?.some((key) => blockedKeys.has(key))) {
        return false;
      }
    }
    return true;
  });
}

async function isMediaCandidateLinkedToLiving(
  candidate: string,
  candidateKeys: readonly string[],
  repository: OgEntityStore,
  livingIds: ReadonlySet<string>,
  lazyBlockedKeys: { value: ReadonlySet<string> | null }
): Promise<boolean> {
  if (typeof repository.isMediaUrlLinkedToLiving === 'function') {
    return repository.isMediaUrlLinkedToLiving(candidate);
  }
  if (livingIds.size === 0) {
    return false;
  }
  if (typeof repository.isMediaUrlLinkedToLivingPerson === 'function') {
    return repository.isMediaUrlLinkedToLivingPerson(candidate, livingIds);
  }
  if (lazyBlockedKeys.value === null) {
    lazyBlockedKeys.value = await loadLivingLinkedMediaKeySet(repository, livingIds);
  }
  return candidateKeys.some((key) => lazyBlockedKeys.value?.has(key) === true);
}

/**
 * Resolves the first resvg-decodable portrait vignette for a confirmed-deceased person across
 * `[person.thumb_url, person.portrait_url, ...linkedPortraitMediaUrls]` (deduplicated).
 * Fails closed when `repository.getLivingPersonIds` is missing or any candidate URL is linked
 * to a living person directly or through an event.
 */
export async function resolvePersonPortraitVignetteDataUri(
  person: RawPerson,
  repository: OgEntityStore,
  mediaStore?: MediaStore,
  maxBytes: number = MAX_OG_VIGNETTE_BYTES
): Promise<string | undefined> {
  if (!mediaStore || typeof repository.getLivingPersonIds !== 'function') {
    return undefined;
  }
  const livingIds = await repository.getLivingPersonIds();
  const lazyBlockedKeys: { value: ReadonlySet<string> | null } = { value: null };

  const tried = new Set<string>();
  const collectSafeCandidateKeySets = async (
    rawCandidates: readonly (string | null | undefined)[]
  ): Promise<Array<readonly string[]>> => {
    const keySets: Array<readonly string[]> = [];
    for (const rawCandidate of rawCandidates) {
      const trimmed = rawCandidate?.trim();
      if (!trimmed || tried.has(trimmed)) {
        continue;
      }
      tried.add(trimmed);
      const keys = normalizeVignetteCandidateKeys(trimmed);
      if (!keys) {
        continue;
      }
      if (await isMediaCandidateLinkedToLiving(trimmed, keys, repository, livingIds, lazyBlockedKeys)) {
        continue;
      }
      keySets.push(keys);
    }
    return keySets;
  };

  const directKeySets = await collectSafeCandidateKeySets([person.thumb_url, person.portrait_url]);
  if (directKeySets.length > 0) {
    const resolvedDirect = await resolveFirstValidVignetteFromCandidates(directKeySets, mediaStore, maxBytes);
    if (resolvedDirect) {
      return resolvedDirect;
    }
  }

  const linkedMedia = await listSafePortraitMediaForDeceasedPerson(person.id, repository);
  const linkedRawCandidates: Array<string | null | undefined> = [];
  for (const item of linkedMedia) {
    linkedRawCandidates.push(item.thumb_file, item.file);
  }
  const linkedKeySets = await collectSafeCandidateKeySets(linkedRawCandidates);
  if (linkedKeySets.length > 0) {
    return resolveFirstValidVignetteFromCandidates(linkedKeySets, mediaStore, maxBytes);
  }

  return undefined;
}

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

export async function resolveStoryVignetteDataUri(params: {
  story: OgStoryMetadataInput;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  assetHandler?: AssetHandler | undefined;
  origin: string;
  refYear?: number | undefined;
}): Promise<{ readonly dataUri: string; readonly align: 'top' | 'center' } | null> {
  const { story, siteConfig, repository, mediaStore, assetHandler, origin, refYear } = params;
  const coverCandidates = story.coverMediaCandidates ?? [];

  if (coverCandidates.length > 0 && (mediaStore || assetHandler)) {
    const livingIds =
      typeof repository.getLivingPersonIds === 'function' ? await repository.getLivingPersonIds() : null;
    let cachedLivingMediaKeys: ReadonlySet<string> | null = null;

    const isCandidateLinkedToLiving = async (
      candidate: string,
      candidateKeys: readonly string[]
    ): Promise<boolean> => {
      if (typeof repository.isMediaUrlLinkedToLiving === 'function') {
        return repository.isMediaUrlLinkedToLiving(candidate);
      }
      if (
        typeof repository.isMediaUrlLinkedToLivingPerson === 'function' &&
        livingIds &&
        livingIds.size > 0
      ) {
        return repository.isMediaUrlLinkedToLivingPerson(candidate, livingIds);
      }
      if (livingIds && livingIds.size > 0) {
        if (cachedLivingMediaKeys === null) {
          cachedLivingMediaKeys = await loadLivingLinkedMediaKeySet(repository, livingIds);
        }
        return candidateKeys.some((key) => cachedLivingMediaKeys?.has(key) === true);
      }
      return false;
    };

    for (const candidate of coverCandidates) {
      const candidateKeys = normalizeVignetteCandidateKeys(candidate);
      if (!candidateKeys) {
        continue;
      }
      if (await isCandidateLinkedToLiving(candidate, candidateKeys)) {
        continue;
      }
      if (mediaStore) {
        const fromMediaStore = await resolveFirstValidVignetteFromCandidates(
          [candidateKeys],
          mediaStore,
          MAX_OG_VIGNETTE_BYTES
        );
        if (fromMediaStore) {
          return { dataUri: fromMediaStore, align: 'center' };
        }
      }
      if (assetHandler) {
        const fromAsset = await resolveAssetVignetteDataUri(
          candidate,
          assetHandler,
          origin,
          MAX_OG_VIGNETTE_BYTES
        );
        if (fromAsset) {
          return { dataUri: fromAsset, align: 'center' };
        }
      }
    }
  }

  if (story.person && !isOgPersonRedacted(story.person, siteConfig.privacy, refYear)) {
    const portraitDataUri = await resolvePersonPortraitVignetteDataUri(story.person, repository, mediaStore);
    if (portraitDataUri) {
      return { dataUri: portraitDataUri, align: 'top' };
    }
  }

  return null;
}

export async function resolveReadingScanVignetteDataUri(params: {
  imageUrl?: string | null | undefined;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  assetHandler?: AssetHandler | undefined;
  origin: string;
}): Promise<string | null> {
  const { imageUrl, repository, mediaStore, assetHandler, origin } = params;
  const candidate = imageUrl?.trim();
  if (!candidate || (!mediaStore && !assetHandler)) {
    return null;
  }
  const candidateKeys = normalizeVignetteCandidateKeys(candidate);
  if (!candidateKeys) {
    return null;
  }
  if (typeof repository.getLivingPersonIds !== 'function') {
    return null;
  }
  const livingIds = await repository.getLivingPersonIds();
  if (livingIds.size > 0) {
    if (typeof repository.isMediaUrlLinkedToLiving === 'function') {
      if (await repository.isMediaUrlLinkedToLiving(candidate)) {
        return null;
      }
    } else if (typeof repository.isMediaUrlLinkedToLivingPerson === 'function') {
      if (await repository.isMediaUrlLinkedToLivingPerson(candidate, livingIds)) {
        return null;
      }
    } else {
      const livingMediaKeys = await loadLivingLinkedMediaKeySet(repository, livingIds);
      if (candidateKeys.some((key) => livingMediaKeys.has(key))) {
        return null;
      }
    }
  }

  if (mediaStore) {
    const fromMediaStore = await resolveFirstValidVignetteFromCandidates(
      [candidateKeys],
      mediaStore,
      MAX_OG_VIGNETTE_BYTES
    );
    if (fromMediaStore) {
      return fromMediaStore;
    }
  }
  if (assetHandler) {
    const fromAsset = await resolveAssetVignetteDataUri(
      candidate,
      assetHandler,
      origin,
      MAX_OG_VIGNETTE_BYTES
    );
    if (fromAsset) {
      return fromAsset;
    }
  }
  return null;
}

export async function resolveBookCoverVignetteDataUri(params: {
  coverPreviewUrl: string | null | undefined;
  repository?: OgEntityStore | undefined;
  mediaStore?: MediaStore | undefined;
  assetHandler?: AssetHandler | undefined;
  origin: string;
}): Promise<string | undefined> {
  const { coverPreviewUrl, repository, mediaStore, assetHandler, origin } = params;
  const trimmed = coverPreviewUrl?.trim();
  if (!trimmed || !isSafeSameOriginRelativePath(trimmed)) {
    return undefined;
  }
  const normalizedRel = trimmed.replace(/^\/+/, '');
  if (!normalizedRel.startsWith('books/')) {
    return undefined;
  }
  const candidateKeys = normalizeVignetteCandidateKeys(trimmed);
  if (!candidateKeys) {
    return undefined;
  }
  if (repository && typeof repository.getLivingPersonIds === 'function') {
    const livingIds = await repository.getLivingPersonIds();
    const lazyBlockedKeys: { value: ReadonlySet<string> | null } = { value: null };
    if (
      await isMediaCandidateLinkedToLiving(trimmed, candidateKeys, repository, livingIds, lazyBlockedKeys)
    ) {
      return undefined;
    }
  }
  if (mediaStore) {
    const fromMediaStore = await resolveFirstValidVignetteFromCandidates(
      [candidateKeys],
      mediaStore,
      MAX_OG_VIGNETTE_BYTES
    );
    if (fromMediaStore) {
      return fromMediaStore;
    }
  }
  if (assetHandler) {
    const fromAsset = await resolveAssetVignetteDataUri(trimmed, assetHandler, origin, MAX_OG_VIGNETTE_BYTES);
    if (fromAsset) {
      return fromAsset;
    }
  }
  return undefined;
}
