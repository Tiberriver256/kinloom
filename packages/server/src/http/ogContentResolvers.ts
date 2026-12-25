import {
  type AssetHandler,
  type BookOgFormat,
  type Clock,
  type EntityReadStore,
  extractPodcastEpisodes,
  extractReadingExcerpt,
  formatEvidenceTabLabel,
  isLivingOnlyNarrative,
  isOgPersonRedacted,
  isSafeSameOriginRelativePath,
  type KinloomSiteConfig,
  type Narrative,
  type OgAudioEpisodeMetadataInput,
  type OgReadingDocumentMetadataInput,
  type OgStoryMetadataInput,
  type Place,
  parseEntityPayload,
  type RawPerson,
  type ReadingsBundle,
  ReadingsBundleSchema,
  readPodcastAudioMeta,
  resolveAllowedOgBranch,
  resolveAllowedOgEra,
  type SeoRecipeIngredientInput,
  type SeoRecipeJsonLdInput,
  type SeoRecipeStepInput,
  type SpecialtyStory,
  SpecialtyStorySchema,
  safeParseEntityPayload,
  sanitizeOgAudioTimestamp,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
  scrubLivingNames,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import { compileLivingNamePatternFromStore } from '../services/livingPrivacy.js';
import { fnv1aHex64 } from '../services/ogImageHelpers.js';
import type { KinloomServerPlugin, KinloomServerPorts, ResolvedPluginOgContent } from './pluginLifecycle.js';

const MAX_OG_QUERY_PARAM_LENGTH = 128;
const SAFE_STORY_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const SAFE_READING_SOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SAFE_READING_PAGE_PATTERN = /^[1-9]\d{0,3}$/;
const SAFE_YEAR_PATTERN = /^\d{1,4}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional stripping of ASCII control chars in query sanitization
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/g;

export type OgEntityStore = Pick<EntityReadStore, 'getEntity'> &
  Partial<
    Pick<
      EntityReadStore,
      | 'findMediaUrlsLinkedToLiving'
      | 'getCacheIdentity'
      | 'getEntitiesBatch'
      | 'getEntitiesBySlugsBatch'
      | 'getEntityBySlug'
      | 'getHeadRevisionId'
      | 'getLivingPersonIds'
      | 'isMediaUrlLinkedToLiving'
      | 'isMediaUrlLinkedToLivingPerson'
      | 'listPortraitMediaForPerson'
      | 'loadActiveEntitiesByTypes'
      | 'loadActiveKinshipEdges'
      | 'loadActiveSnapshot'
      | 'loadReadingSourceLinkedEntities'
    >
  >;

export { sanitizeOgAudioTimestamp, sanitizeOgBookFormat, sanitizeOgBookVolume };

export function sanitizeOgQueryValue(raw: string | null | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const cleaned = raw.replace(CONTROL_CHAR_PATTERN, '').trim();
  if (!cleaned || cleaned.length > MAX_OG_QUERY_PARAM_LENGTH) {
    return undefined;
  }
  return cleaned;
}

export function sanitizeOgYearValue(raw: string | null | undefined): string | undefined {
  const cleaned = sanitizeOgQueryValue(raw);
  if (!cleaned || !SAFE_YEAR_PATTERN.test(cleaned)) {
    return undefined;
  }
  const numericYear = Number.parseInt(cleaned, 10);
  if (!Number.isFinite(numericYear) || numericYear < 1 || numericYear > 2999) {
    return undefined;
  }
  return cleaned;
}

export function sanitizeOgEvidenceTab(raw: string | null | undefined): string | undefined {
  const cleaned = sanitizeOgQueryValue(raw)?.toLowerCase();
  if (!cleaned || !formatEvidenceTabLabel(cleaned)) {
    return undefined;
  }
  return cleaned;
}

export function sanitizeOgReadingSourceId(raw: string | null | undefined): string | undefined {
  const cleaned = sanitizeOgQueryValue(raw);
  if (!cleaned || !SAFE_READING_SOURCE_ID_PATTERN.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

export function sanitizeOgReadingPage(raw: string | number | null | undefined): number | undefined {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1 && raw <= 9999 ? raw : undefined;
  }
  const cleaned = sanitizeOgQueryValue(raw);
  if (!cleaned || !SAFE_READING_PAGE_PATTERN.test(cleaned)) {
    return undefined;
  }
  const parsed = Number.parseInt(cleaned, 10);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 9999 ? parsed : undefined;
}

export function sanitizeOgBranchValue(
  raw: string | null | undefined,
  siteConfig: Pick<KinloomSiteConfig, 'branches'>
): string | undefined {
  const cleaned = sanitizeOgQueryValue(raw);
  if (!cleaned) {
    return undefined;
  }
  return resolveAllowedOgBranch(cleaned, siteConfig)?.id;
}

export function sanitizeOgEraValue(
  raw: string | null | undefined,
  siteConfig: Pick<KinloomSiteConfig, 'migrationEras'>
): string | undefined {
  const cleaned = sanitizeOgQueryValue(raw);
  if (!cleaned) {
    return undefined;
  }
  return resolveAllowedOgEra(cleaned, siteConfig)?.id;
}

export async function lookupOgPersonEntity(
  entityStore: Pick<EntityReadStore, 'getEntity'> & Partial<Pick<EntityReadStore, 'getEntityBySlug'>>,
  idOrSlug: string
): Promise<RawPerson | null> {
  if (entityStore.getEntityBySlug) {
    const bySlug = await entityStore.getEntityBySlug('person', idOrSlug);
    if (bySlug && !bySlug.deleted_at) {
      return parseEntityPayload('person', bySlug.data);
    }
    return null;
  }
  const byId = await entityStore.getEntity('person', idOrSlug);
  if (byId && !byId.deleted_at) {
    return parseEntityPayload('person', storedRecordToEntityPayload(byId));
  }
  return null;
}

export async function lookupOgPlaceEntity(
  entityStore: Pick<EntityReadStore, 'getEntity'> & Partial<Pick<EntityReadStore, 'getEntityBySlug'>>,
  idOrSlug: string
): Promise<Place | null> {
  if (entityStore.getEntityBySlug) {
    const bySlug = await entityStore.getEntityBySlug('place', idOrSlug);
    if (bySlug && !bySlug.deleted_at) {
      return parseEntityPayload('place', bySlug.data);
    }
    return null;
  }
  const byId = await entityStore.getEntity('place', idOrSlug);
  if (byId && !byId.deleted_at) {
    return parseEntityPayload('place', storedRecordToEntityPayload(byId));
  }
  return null;
}

/**
 * Loads a compiled story JSON asset from `/stories/<slug>.story.json` via `assetHandler`.
 * Validates slug format to prevent path traversal and parses with `SpecialtyStorySchema`.
 * Returns raw story metadata; callers must evaluate living-person privacy rules before
 * emitting any public OG metadata or cards.
 */
export async function loadStoryForOg(params: {
  readonly slug: string;
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin: string;
}): Promise<SpecialtyStory | null> {
  const { slug, assetHandler, origin } = params;
  const trimmed = slug.trim();
  if (!assetHandler || !trimmed || !SAFE_STORY_SLUG_PATTERN.test(trimmed)) {
    return null;
  }

  try {
    const storyUrl = new URL(`/stories/${encodeURIComponent(trimmed)}.story.json`, origin);
    const response = await assetHandler.fetch(new Request(storyUrl.toString(), { method: 'GET' }));
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const raw: unknown = await response.json();
    const parsed = SpecialtyStorySchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type ResolvedSafeStoryOg =
  | { readonly status: 'missing' }
  | { readonly status: 'redacted' }
  | { readonly status: 'ok'; readonly story: OgStoryMetadataInput };

export interface LoadedReadingsBundleForOg {
  readonly bundle: ReadingsBundle;
  readonly eventIdsBySourceId: ReadonlyMap<string, readonly string[]>;
  readonly versionHash: string;
}

interface CachedReadingsBundleEntry extends LoadedReadingsBundleForOg {
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly expiresAtMs: number | null;
}

const READINGS_BUNDLE_FALLBACK_TTL_MS = 30_000;
const MAX_READINGS_BUNDLE_ORIGINS_PER_HANDLER = 16;

// Synchronous isolate value cache keyed by AssetHandler identity and origin (never stores Promises).
const readingsBundleOgCaches = new WeakMap<AssetHandler, Map<string, CachedReadingsBundleEntry>>();

function buildEventIdsBySourceId(bundle: ReadingsBundle): ReadonlyMap<string, readonly string[]> {
  const bySourceId = new Map<string, string[]>();
  for (const [eventId, sourcePages] of Object.entries(bundle.event_page_map)) {
    if (!sourcePages) {
      continue;
    }
    for (const sourceId of Object.keys(sourcePages)) {
      let eventIds = bySourceId.get(sourceId);
      if (!eventIds) {
        eventIds = [];
        bySourceId.set(sourceId, eventIds);
      }
      eventIds.push(eventId);
    }
  }
  return bySourceId;
}

function getReadingsBundleOriginMap(assetHandler: AssetHandler): Map<string, CachedReadingsBundleEntry> {
  let originMap = readingsBundleOgCaches.get(assetHandler);
  if (!originMap) {
    originMap = new Map<string, CachedReadingsBundleEntry>();
    readingsBundleOgCaches.set(assetHandler, originMap);
  }
  return originMap;
}

function setCachedReadingsBundleEntry(
  assetHandler: AssetHandler,
  origin: string,
  entry: CachedReadingsBundleEntry
): void {
  const originMap = getReadingsBundleOriginMap(assetHandler);
  if (!originMap.has(origin) && originMap.size >= MAX_READINGS_BUNDLE_ORIGINS_PER_HANDLER) {
    const oldestKey = originMap.keys().next().value;
    if (oldestKey !== undefined) {
      originMap.delete(oldestKey);
    }
  }
  originMap.set(origin, entry);
}

function deleteCachedReadingsBundleEntry(assetHandler: AssetHandler, origin: string): void {
  readingsBundleOgCaches.get(assetHandler)?.delete(origin);
}

export async function loadCachedReadingsBundleForOg(params: {
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin: string;
}): Promise<LoadedReadingsBundleForOg | null> {
  const { assetHandler, origin } = params;
  if (!assetHandler) {
    return null;
  }

  const cached = readingsBundleOgCaches.get(assetHandler)?.get(origin);
  if (cached) {
    const hasValidator = cached.etag !== null || cached.lastModified !== null;
    if (!hasValidator && cached.expiresAtMs !== null && Date.now() < cached.expiresAtMs) {
      return {
        bundle: cached.bundle,
        eventIdsBySourceId: cached.eventIdsBySourceId,
        versionHash: cached.versionHash,
      };
    }
  }

  try {
    const readingsUrl = new URL('/data/readings.json', origin);
    const headers = new Headers();
    if (cached?.etag) {
      headers.set('if-none-match', cached.etag);
    } else if (cached?.lastModified) {
      headers.set('if-modified-since', cached.lastModified);
    }

    const response = await assetHandler.fetch(
      new Request(readingsUrl.toString(), { method: 'GET', headers })
    );
    if (response.status === 304 && cached) {
      await response.body?.cancel().catch(() => undefined);
      return {
        bundle: cached.bundle,
        eventIdsBySourceId: cached.eventIdsBySourceId,
        versionHash: cached.versionHash,
      };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      deleteCachedReadingsBundleEntry(assetHandler, origin);
      return null;
    }

    const responseEtag = response.headers.get('etag')?.trim() || null;
    const responseLastModified = response.headers.get('last-modified')?.trim() || null;
    if (
      cached &&
      ((responseEtag !== null && cached.etag === responseEtag) ||
        (responseEtag === null &&
          responseLastModified !== null &&
          cached.lastModified === responseLastModified))
    ) {
      await response.body?.cancel().catch(() => undefined);
      return {
        bundle: cached.bundle,
        eventIdsBySourceId: cached.eventIdsBySourceId,
        versionHash: cached.versionHash,
      };
    }

    const rawText = await response.text();
    const raw: unknown = JSON.parse(rawText);
    const parsed = ReadingsBundleSchema.safeParse(raw);
    if (!parsed.success) {
      deleteCachedReadingsBundleEntry(assetHandler, origin);
      return null;
    }

    const eventIdsBySourceId = buildEventIdsBySourceId(parsed.data);
    const versionHash = fnv1aHex64(rawText);
    const hasValidator = responseEtag !== null || responseLastModified !== null;
    setCachedReadingsBundleEntry(assetHandler, origin, {
      bundle: parsed.data,
      eventIdsBySourceId,
      versionHash,
      etag: responseEtag,
      lastModified: responseLastModified,
      expiresAtMs: hasValidator ? null : Date.now() + READINGS_BUNDLE_FALLBACK_TTL_MS,
    });
    return { bundle: parsed.data, eventIdsBySourceId, versionHash };
  } catch {
    return null;
  }
}

/**
 * Loads the compiled `data/readings.json` bundle via `assetHandler`.
 * Reuses a synchronous isolate value cache invalidated by `ETag`/`Last-Modified` validators or a
 * short bounded TTL when validators are absent.
 * Returns raw reading documents; callers must enforce living-person privacy checks before
 * emitting any public Open Graph metadata or cards.
 */
export async function loadReadingsBundleForOg(params: {
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin: string;
}): Promise<ReadingsBundle | null> {
  const loaded = await loadCachedReadingsBundleForOg(params);
  return loaded ? loaded.bundle : null;
}

export type ResolvedSafeReadingOg =
  | { readonly status: 'missing' }
  | { readonly status: 'redacted' }
  | { readonly status: 'ok'; readonly document: OgReadingDocumentMetadataInput };

/**
 * Resolves a reading document and page from `data/readings.json` for Open Graph metadata/cards
 * with fail-closed living-person redaction across linked sources, cited events, linked people,
 * author/provenance metadata, and transcript text (pre-filtered output).
 */
export async function resolveSafeReadingDocumentForOg(params: {
  readonly sourceId: string;
  readonly page?: number | undefined;
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin: string;
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear?: number | undefined;
  readonly preloadedReadings?: LoadedReadingsBundleForOg | undefined;
}): Promise<ResolvedSafeReadingOg> {
  const { sourceId, page, assetHandler, origin, entityStore, siteConfig, referenceYear, preloadedReadings } =
    params;
  const safeSourceId = sanitizeOgReadingSourceId(sourceId);
  if (!safeSourceId) {
    return { status: 'missing' };
  }

  const loadedReadings = preloadedReadings ?? (await loadCachedReadingsBundleForOg({ assetHandler, origin }));
  if (!loadedReadings) {
    return { status: 'missing' };
  }
  const readings = loadedReadings.bundle;

  const doc = readings.documents[safeSourceId];
  if (!doc || doc.pages.length === 0) {
    return { status: 'missing' };
  }

  const resolvedPage =
    page !== undefined ? (doc.pages.find((entry) => entry.page === page) ?? null) : (doc.pages[0] ?? null);
  if (!resolvedPage) {
    return { status: 'missing' };
  }

  // Fail closed when privacy context cannot be verified from the entity store.
  if (typeof entityStore.getLivingPersonIds !== 'function') {
    return { status: 'redacted' };
  }

  const [livingIds, sourceRecord] = await Promise.all([
    entityStore.getLivingPersonIds(),
    entityStore.getEntity('source', safeSourceId),
  ]);

  if (sourceRecord?.deleted_at) {
    return { status: 'missing' };
  }

  const effectiveRefYear = referenceYear ?? siteConfig.privacy.referenceYear ?? 0;

  if (livingIds.size > 0) {
    const mappedEventIdList = loadedReadings.eventIdsBySourceId.get(doc.source_id) ?? [];
    const mappedEventIds = new Set<string>(mappedEventIdList);

    let candidateEntities: readonly {
      readonly entity_type: string;
      readonly entity_id: string;
      readonly data: Record<string, unknown>;
      readonly deleted_at: string | null;
    }[];

    if (typeof entityStore.loadReadingSourceLinkedEntities === 'function') {
      const targeted = await entityStore.loadReadingSourceLinkedEntities(doc.source_id, mappedEventIdList);
      if (targeted.has_malformed_active_event) {
        // Fail closed on malformed active event rows when living people exist.
        return { status: 'redacted' };
      }
      candidateEntities = targeted.entities;
    } else {
      const loaded =
        typeof entityStore.loadActiveEntitiesByTypes === 'function'
          ? await entityStore.loadActiveEntitiesByTypes(['event', 'media', 'narrative'])
          : typeof entityStore.loadActiveSnapshot === 'function'
            ? await entityStore.loadActiveSnapshot()
            : null;
      if (!loaded) {
        return { status: 'redacted' };
      }
      candidateEntities = loaded.entities;
    }

    for (const row of candidateEntities) {
      if (row.deleted_at !== null) {
        continue;
      }
      if (row.entity_type === 'event') {
        const parsedEvent = safeParseEntityPayload('event', row.data);
        if (!parsedEvent.success) {
          // Fail closed on malformed active event rows when living people exist.
          return { status: 'redacted' };
        }
        const ev = parsedEvent.data;
        const citesSource =
          mappedEventIds.has(ev.id) || ev.sources.some((citation) => citation.source_id === doc.source_id);
        if (citesSource && ev.participants.some((participant) => livingIds.has(participant.person_id))) {
          return { status: 'redacted' };
        }
        continue;
      }
      if (row.entity_type === 'media') {
        const parsedMedia = safeParseEntityPayload('media', row.data);
        if (!parsedMedia.success) {
          continue;
        }
        const media = parsedMedia.data;
        if (media.source_id !== doc.source_id) {
          continue;
        }
        const linkedIds = [...(media.person_id ? [media.person_id] : []), ...(media.person_ids ?? [])];
        if (linkedIds.some((pid) => livingIds.has(pid))) {
          return { status: 'redacted' };
        }
        continue;
      }
      if (row.entity_type === 'narrative') {
        const parsedNarrative = safeParseEntityPayload('narrative', row.data);
        if (!parsedNarrative.success) {
          continue;
        }
        const narrative = parsedNarrative.data;
        if (!narrative.source_ids.includes(doc.source_id)) {
          continue;
        }
        if (
          (narrative.subject_person_id && livingIds.has(narrative.subject_person_id)) ||
          isLivingOnlyNarrative(narrative, livingIds) ||
          narrative.person_ids.some((pid) => livingIds.has(pid))
        ) {
          return { status: 'redacted' };
        }
      }
    }
  }

  const safeTitle = doc.title.trim();
  const safePageLabel = resolvedPage.label.trim();
  let safeAuthor: string | null = doc.author.trim() || null;
  let safeProvenance: string | null = doc.provenance.trim() || null;
  let safeText = resolvedPage.text;

  if (safeAuthor && safeAuthor.toLowerCase() === 'living') {
    safeAuthor = null;
  }

  if (livingIds.size > 0) {
    const rawLivingPattern = await compileLivingNamePatternFromStore(
      entityStore,
      siteConfig,
      effectiveRefYear,
      livingIds
    );
    const livingPattern = rawLivingPattern ? new RegExp(rawLivingPattern.source, 'giu') : null;
    if (livingPattern) {
      const normalizedSourceId = doc.source_id.replaceAll(/[-_.:]+/g, ' ');
      if (
        scrubLivingNames(normalizedSourceId, livingPattern) !== normalizedSourceId ||
        scrubLivingNames(safeTitle, livingPattern) !== safeTitle ||
        scrubLivingNames(safePageLabel, livingPattern) !== safePageLabel
      ) {
        return { status: 'redacted' };
      }
      if (safeAuthor && scrubLivingNames(safeAuthor, livingPattern) !== safeAuthor) {
        safeAuthor = null;
      }
      if (safeProvenance && scrubLivingNames(safeProvenance, livingPattern) !== safeProvenance) {
        safeProvenance = null;
      }
      safeText = scrubLivingNames(safeText, livingPattern);
    }
  }

  const safeExcerpt = extractReadingExcerpt(safeText, 180) || null;

  return {
    status: 'ok',
    document: {
      sourceId: doc.source_id,
      title: safeTitle,
      author: safeAuthor,
      provenance: safeProvenance,
      page: resolvedPage.page,
      pageLabel: safePageLabel,
      totalPages: doc.pages.length,
      excerpt: safeExcerpt,
      imageUrl: resolvedPage.image_url?.trim() || null,
    },
  };
}

/**
 * Resolves a story for Open Graph metadata/cards with full deleted-entity filtering
 * and living-person privacy enforcement (pre-filtered output: never returns living names).
 */
export async function resolveSafeStoryForOg(params: {
  readonly slug: string;
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin: string;
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear?: number | undefined;
}): Promise<ResolvedSafeStoryOg> {
  const { slug, assetHandler, origin, entityStore, siteConfig, referenceYear } = params;
  const loadedStory = await loadStoryForOg({ slug, assetHandler, origin });
  if (!loadedStory) {
    return { status: 'missing' };
  }

  const effectiveRefYear = referenceYear ?? siteConfig.privacy.referenceYear ?? 0;

  // Parallelize living-ID, narrative, and subject-person lookups while preserving soft-delete detection.
  const [livingIds, narrativeResult, personResult] = await Promise.all([
    entityStore.getLivingPersonIds ? entityStore.getLivingPersonIds() : Promise.resolve(new Set<string>()),
    (async () => {
      const narrativeById = await entityStore.getEntity('narrative', loadedStory.id);
      if (narrativeById) {
        return { kind: 'byId' as const, record: narrativeById };
      }
      if (entityStore.getEntityBySlug) {
        const narrativeBySlug = await entityStore.getEntityBySlug('narrative', loadedStory.slug);
        if (narrativeBySlug) {
          return { kind: 'bySlug' as const, row: narrativeBySlug };
        }
      }
      return null;
    })(),
    loadedStory.personId
      ? (async () => {
          const personId = loadedStory.personId as string;
          const rawById = await entityStore.getEntity('person', personId);
          if (rawById) {
            return { kind: 'byId' as const, record: rawById };
          }
          if (entityStore.getEntityBySlug) {
            const rawBySlug = await entityStore.getEntityBySlug('person', personId);
            if (rawBySlug) {
              return { kind: 'bySlug' as const, row: rawBySlug };
            }
          }
          return null;
        })()
      : Promise.resolve(null),
  ]);

  // Check matching narrative record in repository for soft deletion or living-person linkage.
  if (narrativeResult) {
    const deletedAt =
      narrativeResult.kind === 'byId' ? narrativeResult.record.deleted_at : narrativeResult.row.deleted_at;
    if (deletedAt) {
      return { status: 'missing' };
    }
    const narrative = parseEntityPayload(
      'narrative',
      narrativeResult.kind === 'byId'
        ? storedRecordToEntityPayload(narrativeResult.record)
        : narrativeResult.row.data
    );
    if (
      (narrative.subject_person_id && livingIds.has(narrative.subject_person_id)) ||
      isLivingOnlyNarrative(narrative, livingIds) ||
      narrative.person_ids.some((pid) => livingIds.has(pid))
    ) {
      return { status: 'redacted' };
    }
  }

  let storyPerson: RawPerson | null = null;
  if (loadedStory.personId) {
    if (personResult) {
      const deletedAt =
        personResult.kind === 'byId' ? personResult.record.deleted_at : personResult.row.deleted_at;
      if (deletedAt) {
        return { status: 'missing' };
      }
      storyPerson = parseEntityPayload(
        'person',
        personResult.kind === 'byId'
          ? storedRecordToEntityPayload(personResult.record)
          : personResult.row.data
      );
    }
    if (
      livingIds.has(loadedStory.personId) ||
      (storyPerson &&
        (livingIds.has(storyPerson.id) || isOgPersonRedacted(storyPerson, siteConfig.privacy, referenceYear)))
    ) {
      return { status: 'redacted' };
    }
  }

  const safeTitle = loadedStory.title.trim();
  let safeSummary = loadedStory.summary.trim();
  let safeAuthor: string | null = loadedStory.author?.trim() || null;
  if (safeAuthor && safeAuthor.toLowerCase() === 'living') {
    safeAuthor = null;
  }
  if (entityStore.getLivingPersonIds && livingIds.size > 0) {
    const livingPattern = await compileLivingNamePatternFromStore(
      entityStore,
      siteConfig,
      effectiveRefYear,
      livingIds
    );
    if (livingPattern) {
      const slugSpaced = loadedStory.slug.replaceAll(/[-_]+/g, ' ');
      const caseInsensitiveLivingPattern = new RegExp(livingPattern.source, 'giu');
      if (
        caseInsensitiveLivingPattern.test(slugSpaced) ||
        scrubLivingNames(safeTitle, livingPattern) !== safeTitle
      ) {
        return { status: 'redacted' };
      }
      safeSummary = scrubLivingNames(safeSummary, livingPattern).trim();
      if (safeAuthor && scrubLivingNames(safeAuthor, livingPattern) !== safeAuthor) {
        safeAuthor = null;
      }
    }
  }

  const coverMediaCandidates: string[] = [];
  const seenAssets = new Set<string>();
  for (const beat of loadedStory.beats) {
    const asset = beat.media?.asset?.trim();
    if (asset && !seenAssets.has(asset)) {
      seenAssets.add(asset);
      coverMediaCandidates.push(asset);
    }
  }

  return {
    status: 'ok',
    story: {
      slug: loadedStory.slug,
      title: safeTitle,
      summary: safeSummary,
      personId: loadedStory.personId,
      person: storyPerson,
      publishedAt: loadedStory.publishedAt?.trim() || null,
      author: safeAuthor,
      coverMediaCandidates,
    },
  };
}

/**
 * Resolves privacy-filtered Open Graph content from mounted server plugins implementing
 * `resolveOgContent` (e.g. recipes plugin). Applies defense-in-depth living-person name
 * scrubbing and redaction checks. Plugin errors are isolated so OG resolution degrades
 * gracefully to generic route metadata.
 */
export async function resolvePluginOgContentForRoute(params: {
  readonly kind: 'recipe' | 'books' | string;
  readonly slug: string;
  readonly format?: BookOgFormat | undefined;
  readonly volume?: number | undefined;
  readonly canonicalUrl?: string | undefined;
  readonly entityStore?: OgEntityStore | undefined;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly siteConfig: KinloomSiteConfig;
  readonly mode: 'private' | 'public';
  readonly clock?: Clock | undefined;
}): Promise<ResolvedPluginOgContent | null> {
  const { kind, slug, format, volume, canonicalUrl, entityStore, plugins, ports, siteConfig, mode, clock } =
    params;
  if (!plugins || plugins.length === 0 || !ports || (kind !== 'books' && !slug.trim())) {
    return null;
  }

  const ogPlugins = plugins.filter((plugin) => typeof plugin.resolveOgContent === 'function');
  if (ogPlugins.length === 0) {
    return null;
  }

  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
  const effectiveRefYear = refYear ?? 0;
  const privacyStore =
    entityStore && typeof entityStore.getLivingPersonIds === 'function'
      ? (entityStore as OgEntityStore & Pick<EntityReadStore, 'getLivingPersonIds'>)
      : ports.repository;

  let sharedLivingIds: ReadonlySet<string>;
  let sharedLivingPattern: RegExp | null;
  try {
    sharedLivingIds = await privacyStore.getLivingPersonIds();
    sharedLivingPattern =
      sharedLivingIds.size > 0
        ? await compileLivingNamePatternFromStore(privacyStore, siteConfig, effectiveRefYear, sharedLivingIds)
        : null;
  } catch {
    return null;
  }

  for (const plugin of ogPlugins) {
    try {
      const pluginDb =
        plugin.databaseNamespace && ports.pluginDatabaseFactory
          ? ports.pluginDatabaseFactory.forPlugin(plugin.id, plugin.databaseNamespace)
          : undefined;
      const resolved = await plugin.resolveOgContent?.({
        kind,
        slug,
        ...(format ? { format } : {}),
        ...(volume !== undefined ? { volume } : {}),
        ...(canonicalUrl ? { canonicalUrl } : {}),
        ports,
        siteConfig,
        mode,
        clock,
        ...(pluginDb ? { pluginDb } : {}),
        livingPersonIds: sharedLivingIds,
        livingNamePattern: sharedLivingPattern,
      });
      if (!resolved) {
        continue;
      }

      // Defense-in-depth living-person name check and scrubbing across any plugin output.
      const livingIds = sharedLivingIds;
      let attributedPersonRedacted = resolved.attributedPersonRedacted === true;
      let attributedPersonId = resolved.attributedPersonId ?? null;
      let attributedPersonName = resolved.attributedPersonName?.trim() || null;
      let attributedPerson: RawPerson | null = null;

      if (attributedPersonId) {
        let parsedPerson: RawPerson | null = null;
        if (resolved.attributedPerson && resolved.attributedPerson.id === attributedPersonId) {
          parsedPerson = resolved.attributedPerson;
        } else {
          const rawPerson = await ports.repository.getEntity('person', attributedPersonId);
          if (rawPerson && !rawPerson.deleted_at) {
            parsedPerson = parseEntityPayload('person', storedRecordToEntityPayload(rawPerson));
          }
        }
        if (!parsedPerson) {
          attributedPersonId = null;
          attributedPersonName = null;
        } else if (
          livingIds.has(parsedPerson.id) ||
          isOgPersonRedacted(parsedPerson, siteConfig.privacy, refYear)
        ) {
          attributedPersonRedacted = true;
          attributedPersonId = null;
          attributedPersonName = null;
        } else {
          attributedPerson = parsedPerson;
        }
      }

      let safeTitle = resolved.title.trim();
      let safeSummary = resolved.summary?.trim() ?? null;
      const livingPattern = sharedLivingPattern;
      if (livingPattern) {
        const scrubbedTitle = scrubLivingNames(safeTitle, livingPattern).trim();
        if (scrubbedTitle !== safeTitle) {
          attributedPersonRedacted = true;
        }
        safeTitle = scrubbedTitle;
        if (safeSummary) {
          safeSummary = scrubLivingNames(safeSummary, livingPattern).trim();
        }
        if (
          attributedPersonName &&
          scrubLivingNames(attributedPersonName, livingPattern) !== attributedPersonName
        ) {
          attributedPersonRedacted = true;
          attributedPersonName = null;
        }
      }

      let safeRecipeJsonLd: SeoRecipeJsonLdInput | null | undefined = resolved.recipeJsonLd;
      if (safeRecipeJsonLd) {
        const scrubText = (value: string | null | undefined): string => {
          const trimmed = value?.trim() ?? '';
          if (!trimmed) {
            return '';
          }
          return livingPattern ? scrubLivingNames(trimmed, livingPattern).trim() : trimmed;
        };
        const scrubbedIngredients: SeoRecipeIngredientInput[] | undefined = safeRecipeJsonLd.ingredients
          ? safeRecipeJsonLd.ingredients
              .map((ing): SeoRecipeIngredientInput | null => {
                if (typeof ing === 'string') {
                  const clean = scrubText(ing);
                  return clean || null;
                }
                const cleanItem = scrubText(ing.item);
                if (!cleanItem) {
                  return null;
                }
                return {
                  quantity: scrubText(ing.quantity),
                  unit: scrubText(ing.unit),
                  item: cleanItem,
                  note: scrubText(ing.note),
                  group: scrubText(ing.group),
                };
              })
              .filter((ing): ing is SeoRecipeIngredientInput => ing !== null)
          : undefined;
        const scrubbedSteps: SeoRecipeStepInput[] | undefined = safeRecipeJsonLd.steps
          ? safeRecipeJsonLd.steps
              .map((step): SeoRecipeStepInput | null => {
                if (typeof step === 'string') {
                  const clean = scrubText(step);
                  return clean || null;
                }
                const cleanInstruction = scrubText(step.instruction);
                if (!cleanInstruction) {
                  return null;
                }
                return {
                  instruction: cleanInstruction,
                  note: scrubText(step.note),
                };
              })
              .filter((step): step is SeoRecipeStepInput => step !== null)
          : undefined;
        const scrubbedTags = safeRecipeJsonLd.tags
          ? safeRecipeJsonLd.tags.map((tag) => scrubText(tag)).filter((tag) => tag.length > 0)
          : undefined;
        const recipeAuthorRedacted = attributedPersonRedacted || safeRecipeJsonLd.authorRedacted === true;
        safeRecipeJsonLd = {
          ...safeRecipeJsonLd,
          title: safeTitle || scrubText(safeRecipeJsonLd.title),
          description: safeSummary ?? (scrubText(safeRecipeJsonLd.description) || null),
          ...(scrubbedIngredients !== undefined ? { ingredients: scrubbedIngredients } : {}),
          ...(scrubbedSteps !== undefined ? { steps: scrubbedSteps } : {}),
          servings: scrubText(safeRecipeJsonLd.servings) || null,
          ...(scrubbedTags !== undefined ? { tags: scrubbedTags } : {}),
          authorPerson: recipeAuthorRedacted ? null : attributedPerson,
          authorName: recipeAuthorRedacted ? null : attributedPersonName,
          authorRedacted: recipeAuthorRedacted,
        };
      }

      const safeCoverPreviewUrl =
        !attributedPersonRedacted &&
        resolved.coverPreviewUrl &&
        isSafeSameOriginRelativePath(resolved.coverPreviewUrl)
          ? resolved.coverPreviewUrl.trim()
          : null;

      return {
        ...resolved,
        title: safeTitle,
        summary: safeSummary,
        attributedPersonId: attributedPersonRedacted ? null : attributedPersonId,
        attributedPersonName: attributedPersonRedacted ? null : attributedPersonName,
        attributedPerson: attributedPersonRedacted ? null : attributedPerson,
        attributedPersonRedacted,
        coverMediaKey: attributedPersonRedacted ? null : (resolved.coverMediaKey ?? null),
        ...(resolved.coverPreviewUrl !== undefined ? { coverPreviewUrl: safeCoverPreviewUrl } : {}),
        ...(safeRecipeJsonLd !== undefined ? { recipeJsonLd: safeRecipeJsonLd } : {}),
      };
    } catch {
      // Isolate plugin OG lookup failures so HTML/OG requests never fail.
    }
  }

  return null;
}

export type ResolvedSafeAudioEpisodeOg =
  | { readonly status: 'missing' }
  | { readonly status: 'redacted' }
  | { readonly status: 'ok'; readonly episode: OgAudioEpisodeMetadataInput };

/**
 * Resolves a podcast / narrated-audio episode by narrative slug or id for Open Graph metadata,
 * signed `?og=` preview keys, and OG SVG cards using targeted O(1) entity lookups.
 *
 * Living-person privacy state: loads only the target narrative, its linked `person` records,
 * and cached living-person IDs/name patterns from `entityStore`; fails closed
 * (`status: 'redacted'`) if `subject_person_id` or any entry in `narrative.person_ids` is
 * missing or living under `getLivingPersonIds` / `isOgPersonRedacted`; and scrubs living
 * relatives' names from title, description, and author via `compileLivingNamePatternFromStore`.
 */
export async function resolveSafeAudioEpisodeForOg(params: {
  readonly audioParam: string | null | undefined;
  readonly tParam?: string | number | null | undefined;
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear?: number | undefined;
}): Promise<ResolvedSafeAudioEpisodeOg> {
  const cleanedAudio = sanitizeOgQueryValue(params.audioParam);
  if (!cleanedAudio) {
    return { status: 'missing' };
  }
  const startSeconds = sanitizeOgAudioTimestamp(params.tParam);
  const { entityStore, siteConfig } = params;
  const effectiveRefYear =
    params.referenceYear ?? siteConfig.privacy.referenceYear ?? new Date().getUTCFullYear();

  let targetNarrative: Narrative | null = null;
  if (entityStore.getEntityBySlug) {
    const bySlug = await entityStore.getEntityBySlug('narrative', cleanedAudio);
    if (bySlug) {
      if (bySlug.deleted_at) {
        return { status: 'missing' };
      }
      const parsed = safeParseEntityPayload('narrative', bySlug.data);
      if (parsed.success) {
        targetNarrative = parsed.data;
      }
    }
  }
  if (!targetNarrative) {
    const byId = await entityStore.getEntity('narrative', cleanedAudio);
    if (byId) {
      if (byId.deleted_at) {
        return { status: 'missing' };
      }
      const parsed = safeParseEntityPayload('narrative', storedRecordToEntityPayload(byId));
      if (parsed.success) {
        targetNarrative = parsed.data;
      }
    }
  }

  if (!targetNarrative || targetNarrative.kind === 'research_note') {
    return { status: 'missing' };
  }
  if (!readPodcastAudioMeta(targetNarrative)) {
    return { status: 'missing' };
  }

  const referencedIds = new Set<string>(targetNarrative.person_ids);
  if (targetNarrative.subject_person_id) {
    referencedIds.add(targetNarrative.subject_person_id);
  }
  const referencedIdList = [...referencedIds];

  const [livingIds, people] = await Promise.all([
    typeof entityStore.getLivingPersonIds === 'function'
      ? entityStore.getLivingPersonIds()
      : Promise.resolve(new Set<string>()),
    (async (): Promise<RawPerson[]> => {
      if (referencedIdList.length === 0) {
        return [];
      }
      if (typeof entityStore.getEntitiesBatch === 'function') {
        const rows = await entityStore.getEntitiesBatch(
          referencedIdList.map((entityId) => ({ entityType: 'person' as const, entityId }))
        );
        const parsed: RawPerson[] = [];
        for (const record of rows.values()) {
          if (!record || record.deleted_at) {
            continue;
          }
          const result = safeParseEntityPayload('person', storedRecordToEntityPayload(record));
          if (result.success) {
            parsed.push(result.data);
          }
        }
        return parsed;
      }
      const loaded = await Promise.all(
        referencedIdList.map(async (id): Promise<RawPerson | null> => {
          const record = await entityStore.getEntity('person', id);
          if (!record || record.deleted_at) {
            return null;
          }
          const result = safeParseEntityPayload('person', storedRecordToEntityPayload(record));
          return result.success ? result.data : null;
        })
      );
      return loaded.filter((p): p is RawPerson => p !== null);
    })(),
  ]);

  if (isLivingOnlyNarrative(targetNarrative, livingIds)) {
    return { status: 'redacted' };
  }

  const peopleById = new Map(people.map((person) => [person.id, person]));
  for (const personId of referencedIds) {
    if (livingIds.has(personId)) {
      return { status: 'redacted' };
    }
    const person = peopleById.get(personId);
    if (!person || isOgPersonRedacted(person, siteConfig.privacy, effectiveRefYear)) {
      return { status: 'redacted' };
    }
  }

  const episodes = extractPodcastEpisodes({
    people,
    narratives: [targetNarrative],
    privacy: siteConfig.privacy,
    referenceYear: effectiveRefYear,
  });
  const episode = episodes[0];
  if (!episode) {
    return { status: 'redacted' };
  }

  const livingPattern =
    livingIds.size > 0
      ? await compileLivingNamePatternFromStore(entityStore, siteConfig, effectiveRefYear, livingIds)
      : null;

  const safeTitle = livingPattern ? scrubLivingNames(episode.title, livingPattern).trim() : episode.title;
  if (!safeTitle) {
    return { status: 'redacted' };
  }
  const safeDescription = episode.description
    ? (livingPattern ? scrubLivingNames(episode.description, livingPattern).trim() : episode.description) ||
      null
    : null;
  const safeAuthor = episode.author
    ? (livingPattern ? scrubLivingNames(episode.author, livingPattern).trim() : episode.author) || null
    : null;

  return {
    status: 'ok',
    episode: {
      slug: episode.narrativeSlug,
      id: episode.narrativeId,
      title: safeTitle,
      description: safeDescription,
      kind: episode.kind,
      author: safeAuthor,
      durationSeconds: episode.durationSeconds,
      ...(startSeconds !== undefined ? { startSeconds } : {}),
      artworkMediaKey: episode.artworkMediaKey ?? null,
      canonicalPath: episode.canonicalPath,
    },
  };
}
