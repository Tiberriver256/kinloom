import {
  type AssetHandler,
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
import { createLivingMediaUrlChecker, loadLivingLinkedMediaKeySet } from '../../ogLivingMediaPrivacy.js';

export { loadLivingLinkedMediaKeySet };

export async function listSafePortraitMediaForDeceasedPerson(
  personId: string,
  repository: OgEntityStore,
  options?: {
    readonly preloadedLivingIds?: ReadonlySet<string> | undefined;
  }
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

  let livingIds = options?.preloadedLivingIds;
  if (!livingIds) {
    if (typeof repository.getLivingPersonIds !== 'function') {
      return [];
    }
    livingIds = await repository.getLivingPersonIds();
  }
  if (livingIds.size === 0) {
    return rawMedia;
  }

  const nonLivingDirect = rawMedia.filter(
    (item) => !getMediaPersonIds(item).some((pid) => livingIds.has(pid))
  );
  if (nonLivingDirect.length === 0) {
    return [];
  }

  // Prefer indexed living-media URL lookups (media_url_references) over a full 3-table scan.
  if (typeof repository.findMediaUrlsLinkedToLiving === 'function') {
    const candidateUrls = new Set<string>();
    for (const item of nonLivingDirect) {
      for (const candidate of [item.thumb_file, item.file, item.poster_url]) {
        const trimmed = candidate?.trim();
        if (trimmed) {
          candidateUrls.add(trimmed);
        }
      }
    }
    if (candidateUrls.size === 0) {
      return nonLivingDirect;
    }
    const linkedCanonicalUrls = await repository.findMediaUrlsLinkedToLiving([...candidateUrls], livingIds);
    if (linkedCanonicalUrls.size === 0) {
      return nonLivingDirect;
    }
    const blockedKeys = new Set<string>();
    for (const url of linkedCanonicalUrls) {
      const keys = normalizeVignetteCandidateKeys(url);
      if (keys) {
        for (const key of keys) {
          blockedKeys.add(key);
        }
      }
    }
    return nonLivingDirect.filter((item) => {
      for (const candidate of [item.thumb_file, item.file, item.poster_url]) {
        const keys = normalizeVignetteCandidateKeys(candidate);
        if (keys?.some((key) => blockedKeys.has(key))) {
          return false;
        }
      }
      return true;
    });
  }

  if (
    typeof repository.isMediaUrlLinkedToLiving === 'function' ||
    typeof repository.isMediaUrlLinkedToLivingPerson === 'function'
  ) {
    const isLinkedToLiving = createLivingMediaUrlChecker(repository, livingIds);
    const checkedByUrl = new Map<string, boolean>();
    const safeItems: MediaItem[] = [];
    for (const item of nonLivingDirect) {
      let blocked = false;
      for (const candidate of [item.thumb_file, item.file, item.poster_url]) {
        const trimmed = candidate?.trim();
        if (!trimmed) {
          continue;
        }
        let linked = checkedByUrl.get(trimmed);
        if (linked === undefined) {
          const keys = normalizeVignetteCandidateKeys(trimmed);
          linked = await isLinkedToLiving(trimmed, keys ?? undefined);
          checkedByUrl.set(trimmed, linked);
        }
        if (linked) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        safeItems.push(item);
      }
    }
    return safeItems;
  }

  const blockedKeys = await loadLivingLinkedMediaKeySet(repository, livingIds);
  return nonLivingDirect.filter((item) => {
    for (const candidate of [item.thumb_file, item.file, item.poster_url]) {
      const keys = normalizeVignetteCandidateKeys(candidate);
      if (keys?.some((key) => blockedKeys.has(key))) {
        return false;
      }
    }
    return true;
  });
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
  const isLinkedToLiving = createLivingMediaUrlChecker(repository, livingIds);

  const tried = new Set<string>();
  const collectSafeCandidateKeySets = async (
    rawCandidates: readonly (string | null | undefined)[],
    alreadyVerifiedSafe = false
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
      if (!alreadyVerifiedSafe && (await isLinkedToLiving(trimmed, keys))) {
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

  const linkedMedia = await listSafePortraitMediaForDeceasedPerson(person.id, repository, {
    preloadedLivingIds: livingIds,
  });
  const linkedRawCandidates: Array<string | null | undefined> = [];
  for (const item of linkedMedia) {
    linkedRawCandidates.push(item.thumb_file, item.file);
  }
  const linkedKeySets = await collectSafeCandidateKeySets(linkedRawCandidates, true);
  if (linkedKeySets.length > 0) {
    return resolveFirstValidVignetteFromCandidates(linkedKeySets, mediaStore, maxBytes);
  }

  return undefined;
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
    const isCandidateLinkedToLiving = createLivingMediaUrlChecker(repository, livingIds);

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
    const isLinkedToLiving = createLivingMediaUrlChecker(repository, livingIds);
    if (await isLinkedToLiving(candidate, candidateKeys)) {
      return null;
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
    const isLinkedToLiving = createLivingMediaUrlChecker(repository, livingIds);
    if (await isLinkedToLiving(trimmed, candidateKeys)) {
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

/**
 * Resolves a resvg-decodable podcast episode artwork vignette from `mediaStore`.
 *
 * Living-person privacy state (pre-filtered): fails closed when `repository.isMediaUrlLinkedToLiving`
 * is absent and either `repository.getLivingPersonIds` is unavailable or `livingIds` is non-empty
 * without `repository.isMediaUrlLinkedToLivingPerson` (never falling through to a snapshot scan).
 */
export async function resolvePodcastArtworkVignetteDataUri(params: {
  artworkMediaKey: string | null | undefined;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
}): Promise<string | undefined> {
  const { artworkMediaKey, repository, mediaStore } = params;
  if (!artworkMediaKey || !mediaStore) {
    return undefined;
  }
  const normalizedKeys = normalizeVignetteCandidateKeys(artworkMediaKey);
  if (!normalizedKeys || normalizedKeys.length === 0) {
    return undefined;
  }

  let livingIds: ReadonlySet<string> | null = null;
  if (typeof repository.isMediaUrlLinkedToLiving !== 'function') {
    if (typeof repository.getLivingPersonIds !== 'function') {
      // Fail closed when living-person registry is unavailable
      return undefined;
    }
    livingIds = await repository.getLivingPersonIds();
    if (livingIds.size > 0 && typeof repository.isMediaUrlLinkedToLivingPerson !== 'function') {
      // Fail closed when living people exist and we cannot verify media safety
      return undefined;
    }
  }

  const candidatePath = `/media/${artworkMediaKey}`;
  const isLinkedToLiving = createLivingMediaUrlChecker(repository, livingIds);
  if (await isLinkedToLiving(candidatePath, normalizedKeys)) {
    return undefined;
  }

  return resolveFirstValidVignetteFromCandidates([normalizedKeys], mediaStore, MAX_OG_VIGNETTE_BYTES);
}
