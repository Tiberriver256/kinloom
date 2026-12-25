import {
  type Clock,
  collectLivingEventMediaUrls,
  entitySlugLookupCompositeKey,
  findMediaCalloutByKey,
  getMediaPersonIds,
  isOgPersonRedacted,
  type KinloomSiteConfig,
  type MediaItem,
  type OgMediaMetadataInput,
  type RawEvent,
  safeParseEntityPayload,
  sanitizeLightboxQueryParam,
  scrubLivingNames,
  storedRecordToEntityPayload,
  validateMediaForPrivacy,
} from '@kinloom/core';
import { compileLivingNamePatternFromStore } from '../services/livingPrivacy.js';
import { normalizeVignetteCandidateKeys } from '../services/ogImageHelpers.js';
import {
  lookupOgPersonEntity,
  type OgEntityStore,
  resolvePluginOgContentForRoute,
} from './ogContentResolvers.js';
import type { KinloomServerPlugin, KinloomServerPorts } from './pluginLifecycle.js';

export type ResolvedSafeMediaOg =
  | { readonly status: 'missing' }
  | { readonly status: 'redacted' }
  | {
      readonly status: 'ok';
      readonly media: OgMediaMetadataInput;
      readonly vignetteCandidates: readonly string[];
      readonly calloutKey?: string | undefined;
    };

async function loadLivingLinkedMediaKeys(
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

async function isAnyMediaUrlLinkedToLiving(
  urls: readonly string[],
  entityStore: OgEntityStore,
  livingIds: ReadonlySet<string>
): Promise<boolean> {
  if (urls.length === 0) {
    return false;
  }
  if (typeof entityStore.findMediaUrlsLinkedToLiving === 'function') {
    const linkedUrls = await entityStore.findMediaUrlsLinkedToLiving(urls, livingIds);
    return linkedUrls.size > 0;
  }
  if (typeof entityStore.isMediaUrlLinkedToLiving === 'function') {
    for (const url of urls) {
      if (await entityStore.isMediaUrlLinkedToLiving(url)) {
        return true;
      }
    }
    return false;
  }
  if (typeof entityStore.isMediaUrlLinkedToLivingPerson === 'function' && livingIds.size > 0) {
    for (const url of urls) {
      if (await entityStore.isMediaUrlLinkedToLivingPerson(url, livingIds)) {
        return true;
      }
    }
    return false;
  }
  if (livingIds.size > 0) {
    const blockedKeys = await loadLivingLinkedMediaKeys(entityStore, livingIds);
    for (const url of urls) {
      const keys = normalizeVignetteCandidateKeys(url);
      if (keys?.some((key) => blockedKeys.has(key))) {
        return true;
      }
    }
  }
  return false;
}

async function collectEffectiveLivingIdsForMedia(params: {
  readonly media: MediaItem;
  readonly linkedEvent: RawEvent | null;
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly refYear: number | undefined;
  readonly preloadedLivingIds?: ReadonlySet<string> | undefined;
}): Promise<{ readonly ok: true; readonly livingIds: Set<string> } | { readonly ok: false }> {
  const { media, linkedEvent, entityStore, siteConfig, refYear, preloadedLivingIds } = params;
  // Fail closed when living-person state cannot be verified from the repository.
  let baseLivingIds: ReadonlySet<string>;
  if (preloadedLivingIds !== undefined) {
    baseLivingIds = preloadedLivingIds;
  } else {
    if (typeof entityStore.getLivingPersonIds !== 'function') {
      return { ok: false };
    }
    baseLivingIds = await entityStore.getLivingPersonIds();
  }
  const effectiveLivingIds = new Set<string>(baseLivingIds);

  const referencedPersonIds = new Set<string>(getMediaPersonIds(media));
  if (linkedEvent) {
    for (const pt of linkedEvent.participants) {
      referencedPersonIds.add(pt.person_id);
    }
  }

  const nonLivingPersonIds: string[] = [];
  for (const pid of referencedPersonIds) {
    if (effectiveLivingIds.has(pid)) {
      return { ok: false };
    }
    nonLivingPersonIds.push(pid);
  }

  if (nonLivingPersonIds.length === 0) {
    return { ok: true, livingIds: effectiveLivingIds };
  }

  if (typeof entityStore.getEntitiesBySlugsBatch === 'function') {
    const rowsByKey = await entityStore.getEntitiesBySlugsBatch(
      nonLivingPersonIds.map((slugOrId) => ({ entityType: 'person' as const, slugOrId }))
    );
    for (const pid of nonLivingPersonIds) {
      const row = rowsByKey.get(entitySlugLookupCompositeKey('person', pid));
      if (!row || row.deleted_at) {
        return { ok: false };
      }
      const parsedPerson = safeParseEntityPayload('person', row.data);
      // Fail closed when any referenced person ID is malformed, living, or redacted.
      if (
        !parsedPerson.success ||
        effectiveLivingIds.has(parsedPerson.data.id) ||
        isOgPersonRedacted(parsedPerson.data, siteConfig.privacy, refYear)
      ) {
        return { ok: false };
      }
    }
    return { ok: true, livingIds: effectiveLivingIds };
  }

  for (const pid of nonLivingPersonIds) {
    const person = await lookupOgPersonEntity(entityStore, pid);
    // Fail closed when any referenced person ID is missing, deleted, living, or redacted.
    if (
      !person ||
      effectiveLivingIds.has(person.id) ||
      isOgPersonRedacted(person, siteConfig.privacy, refYear)
    ) {
      return { ok: false };
    }
  }

  return { ok: true, livingIds: effectiveLivingIds };
}

function toCaseInsensitiveLivingPattern(pattern: RegExp | null): RegExp | null {
  if (!pattern) {
    return null;
  }
  return new RegExp(pattern.source, 'giu');
}

function containsLivingName(text: string | null | undefined, pattern: RegExp | null): boolean {
  if (!text || !pattern) {
    return false;
  }
  return scrubLivingNames(text, pattern) !== text;
}

/**
 * Resolves an archive media item (or plugin recipe photo) for Open Graph metadata,
 * dynamic `/og/media/:id.png` cards, `?og=` preview keys, and invite previews.
 *
 * Living-person privacy state (pre-filtered, fail-closed):
 * - Enforces {@link validateMediaForPrivacy} across `person_id`, `person_ids`, and `event_id`
 *   participants using effective living-person IDs.
 * - Rejects media URLs referenced by living-person portraits or living-event media lists.
 * - Rejects media captions or callout text containing living-person names.
 */
export async function resolveSafeMediaForOg(params: {
  readonly itemId: string | null | undefined;
  readonly calloutParam?: string | null | undefined;
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly clock?: Clock | undefined;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly mode?: 'private' | 'public' | undefined;
}): Promise<ResolvedSafeMediaOg> {
  const { entityStore, siteConfig, clock, plugins, ports, mode } = params;
  const safeItemId = sanitizeLightboxQueryParam(params.itemId);
  if (!safeItemId) {
    return { status: 'missing' };
  }

  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
  const mediaRecord = await entityStore.getEntity('media', safeItemId);

  if (mediaRecord && !mediaRecord.deleted_at) {
    const parsedMedia = safeParseEntityPayload('media', storedRecordToEntityPayload(mediaRecord));
    if (!parsedMedia.success) {
      return { status: 'missing' };
    }
    const media = parsedMedia.data;

    // Fail closed when living-person state cannot be verified from the repository.
    if (typeof entityStore.getLivingPersonIds !== 'function') {
      return { status: 'redacted' };
    }

    let linkedEvent: RawEvent | null = null;
    let preloadedLivingIds: ReadonlySet<string>;
    if (media.event_id) {
      const [eventRecord, livingIds] = await Promise.all([
        entityStore.getEntity('event', media.event_id),
        entityStore.getLivingPersonIds(),
      ]);
      preloadedLivingIds = livingIds;
      if (!eventRecord || eventRecord.deleted_at) {
        return { status: 'redacted' };
      }
      const parsedEvent = safeParseEntityPayload('event', storedRecordToEntityPayload(eventRecord));
      if (!parsedEvent.success) {
        return { status: 'redacted' };
      }
      linkedEvent = parsedEvent.data;
    } else {
      preloadedLivingIds = await entityStore.getLivingPersonIds();
    }

    const livingCheck = await collectEffectiveLivingIdsForMedia({
      media,
      linkedEvent,
      entityStore,
      siteConfig,
      refYear,
      preloadedLivingIds,
    });
    if (!livingCheck.ok) {
      return { status: 'redacted' };
    }
    const effectiveLivingIds = livingCheck.livingIds;

    const eventsById = linkedEvent
      ? new Map<string, Pick<RawEvent, 'id' | 'participants'>>([[linkedEvent.id, linkedEvent]])
      : undefined;
    const privacyCheck = validateMediaForPrivacy(media, effectiveLivingIds, eventsById);
    if (!privacyCheck.ok) {
      return { status: 'redacted' };
    }

    const mediaUrls = [media.thumb_file, media.file, media.poster_url].filter(
      (value): value is string => typeof value === 'string' && value.trim().length > 0
    );
    const matchedCallout = findMediaCalloutByKey(media.callouts, params.calloutParam);

    const [urlLinkedToLiving, rawLivingPattern] = await Promise.all([
      isAnyMediaUrlLinkedToLiving(mediaUrls, entityStore, effectiveLivingIds),
      effectiveLivingIds.size > 0
        ? compileLivingNamePatternFromStore(entityStore, siteConfig, refYear ?? 0, effectiveLivingIds)
        : Promise.resolve(null),
    ]);
    if (urlLinkedToLiving) {
      return { status: 'redacted' };
    }

    if (rawLivingPattern) {
      const livingPattern = toCaseInsensitiveLivingPattern(rawLivingPattern);
      if (
        containsLivingName(media.caption, livingPattern) ||
        containsLivingName(media.provenance, livingPattern) ||
        containsLivingName(media.person_name, livingPattern) ||
        containsLivingName(matchedCallout?.callout.label, livingPattern) ||
        containsLivingName(matchedCallout?.callout.note, livingPattern)
      ) {
        return { status: 'redacted' };
      }
    }

    const ogMedia: OgMediaMetadataInput = {
      id: media.id,
      kind: media.kind,
      caption: media.caption,
      dateEdtf: media.date_edtf ?? null,
      provenance: media.provenance ?? null,
      personName: media.person_name ?? null,
      calloutKey: matchedCallout?.canonicalKey ?? null,
      calloutLabel: matchedCallout?.callout.label ?? null,
      calloutNote: matchedCallout?.callout.note ?? null,
    };

    return {
      status: 'ok',
      media: ogMedia,
      vignetteCandidates: mediaUrls,
      ...(matchedCallout ? { calloutKey: matchedCallout.canonicalKey } : {}),
    };
  }

  if (plugins && plugins.length > 0 && ports) {
    const resolvedPluginMedia = await resolvePluginOgContentForRoute({
      kind: 'media',
      slug: safeItemId,
      plugins,
      ports,
      siteConfig,
      mode: mode ?? 'private',
      clock,
    });
    if (resolvedPluginMedia) {
      if (resolvedPluginMedia.attributedPersonRedacted) {
        return { status: 'redacted' };
      }
      if (resolvedPluginMedia.coverMediaKey) {
        if (typeof entityStore.getLivingPersonIds !== 'function') {
          return { status: 'redacted' };
        }
        const livingIds = await entityStore.getLivingPersonIds();
        if (await isAnyMediaUrlLinkedToLiving([resolvedPluginMedia.coverMediaKey], entityStore, livingIds)) {
          return { status: 'redacted' };
        }
      }
      const ogMedia: OgMediaMetadataInput = {
        id: safeItemId,
        kind: 'recipe_photo',
        caption: resolvedPluginMedia.title,
        provenance: resolvedPluginMedia.summary ?? null,
        personName: resolvedPluginMedia.attributedPersonName ?? null,
      };
      return {
        status: 'ok',
        media: ogMedia,
        vignetteCandidates: resolvedPluginMedia.coverMediaKey ? [resolvedPluginMedia.coverMediaKey] : [],
      };
    }
  }

  return { status: 'missing' };
}
