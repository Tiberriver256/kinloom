import {
  type AssetHandler,
  type BookOgFormat,
  type Clock,
  type EntityReadStore,
  extractCollectionsFromEntityRows,
  extractReadingExcerpt,
  filterPublicIndexablePlaces,
  formatEvidenceTabLabel,
  isLivingOnlyNarrative,
  isOgPersonRedacted,
  isPersonPubliclyIndexable,
  isSafeSameOriginRelativePath,
  type KinloomSiteConfig,
  type NonKinshipEntityType,
  type OgReadingDocumentMetadataInput,
  type OgStoryMetadataInput,
  type Place,
  parseEntityPayload,
  type RawPerson,
  type ReadingsBundle,
  ReadingsBundleSchema,
  resolveAllowedOgBranch,
  resolveAllowedOgEra,
  type SeoRecipeIngredientInput,
  type SeoRecipeJsonLdInput,
  type SeoRecipeStepInput,
  type SpecialtyStory,
  SpecialtyStorySchema,
  safeParseEntityPayload,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
  scrubLivingNames,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import { compileLivingNamePatternFromStore } from '../services/livingPrivacy.js';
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
      | 'getEntityBySlug'
      | 'getEntitiesBatch'
      | 'getHeadRevisionId'
      | 'getLivingPersonIds'
      | 'isMediaUrlLinkedToLiving'
      | 'isMediaUrlLinkedToLivingPerson'
      | 'listPortraitMediaForPerson'
      | 'loadActiveEntitiesByTypes'
      | 'loadActiveSnapshot'
    >
  >;

export { sanitizeOgBookFormat, sanitizeOgBookVolume };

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

export type ResolvedSafePlaceOg =
  | { readonly status: 'missing' }
  | { readonly status: 'redacted' }
  | { readonly status: 'ok'; readonly place: Place };

const PLACE_PRIVACY_ENTITY_TYPES: readonly NonKinshipEntityType[] = ['person', 'place', 'event', 'narrative'];
const MAX_SAFE_PLACE_INDEX_ENTRIES_PER_STORE = 16;

interface SafePlaceIndexEntry {
  readonly publicPlaceIds: ReadonlySet<string>;
  readonly effectiveLivingIds: ReadonlySet<string>;
}

interface SafePlaceIndexStoreCache {
  headRevisionId: number;
  entries: Map<string, SafePlaceIndexEntry>;
}

const safePlaceIndexCaches = new WeakMap<object, SafePlaceIndexStoreCache>();

async function loadPublicPlaceIndexEntry(params: {
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly effectiveRefYear: number;
}): Promise<SafePlaceIndexEntry | null> {
  const { entityStore, siteConfig, effectiveRefYear } = params;
  if (typeof entityStore.getLivingPersonIds !== 'function') {
    return null;
  }
  if (
    typeof entityStore.loadActiveEntitiesByTypes !== 'function' &&
    typeof entityStore.loadActiveSnapshot !== 'function'
  ) {
    return null;
  }

  const rawHeadRev =
    typeof entityStore.getHeadRevisionId === 'function' ? await entityStore.getHeadRevisionId() : 0;
  const headRevisionId = Number(rawHeadRev);
  const canUseCache = Number.isFinite(headRevisionId) && headRevisionId > 0;
  let cacheKey: string | null = null;
  if (canUseCache) {
    const privacyKey = JSON.stringify(siteConfig.privacy ?? null);
    cacheKey = `${headRevisionId}\0${effectiveRefYear}\0${privacyKey}`;
    const storeCache = safePlaceIndexCaches.get(entityStore);
    if (storeCache && storeCache.headRevisionId === headRevisionId) {
      const cached = storeCache.entries.get(cacheKey);
      if (cached) {
        return cached;
      }
    }
  }

  const [livingIdsFromStore, loaded] = await Promise.all([
    entityStore.getLivingPersonIds(),
    typeof entityStore.loadActiveEntitiesByTypes === 'function'
      ? entityStore.loadActiveEntitiesByTypes(PLACE_PRIVACY_ENTITY_TYPES)
      : (entityStore.loadActiveSnapshot as NonNullable<OgEntityStore['loadActiveSnapshot']>)(),
  ]);

  let collections: ReturnType<typeof extractCollectionsFromEntityRows>;
  try {
    collections = extractCollectionsFromEntityRows(loaded.entities, PLACE_PRIVACY_ENTITY_TYPES);
  } catch {
    return null;
  }

  const effectiveLivingIds = new Set<string>(livingIdsFromStore);
  const effectivePeople: RawPerson[] = collections.people.map((person) => {
    const isLiving =
      livingIdsFromStore.has(person.id) ||
      !isPersonPubliclyIndexable(person, siteConfig.privacy, effectiveRefYear);
    if (isLiving) {
      effectiveLivingIds.add(person.id);
      return person.is_living ? person : { ...person, is_living: true };
    }
    return person;
  });

  const safePlaces = filterPublicIndexablePlaces({
    places: collections.places,
    people: effectivePeople,
    events: collections.events,
    narratives: collections.narratives,
    privacyConfig: siteConfig.privacy,
    referenceYear: effectiveRefYear,
  });

  const entry: SafePlaceIndexEntry = {
    publicPlaceIds: new Set(safePlaces.map((candidate) => candidate.id)),
    effectiveLivingIds,
  };

  if (canUseCache && cacheKey !== null) {
    let storeCache = safePlaceIndexCaches.get(entityStore);
    if (!storeCache || storeCache.headRevisionId !== headRevisionId) {
      storeCache = { headRevisionId, entries: new Map() };
      safePlaceIndexCaches.set(entityStore, storeCache);
    }
    if (
      !storeCache.entries.has(cacheKey) &&
      storeCache.entries.size >= MAX_SAFE_PLACE_INDEX_ENTRIES_PER_STORE
    ) {
      const oldestKey = storeCache.entries.keys().next().value;
      if (oldestKey !== undefined) {
        storeCache.entries.delete(oldestKey);
      }
    }
    storeCache.entries.set(cacheKey, entry);
  }

  return entry;
}

/**
 * Resolves a `Place` for Open Graph metadata, JSON-LD, dynamic OG cards, and preview-key
 * eligibility with fail-closed living-person privacy enforcement.
 *
 * Living-person privacy filter (pre-filtered output): reuses `filterPublicIndexablePlaces`
 * from `@kinloom/core` and `compileLivingNamePatternFromStore` to redact living-only places
 * and places containing living names, failing closed when living-person data or reference
 * year is unavailable, and scrubbing any living names from `name`, `full_name`, and `summary`.
 */
export async function resolveSafePlaceForOg(params: {
  readonly idOrSlug: string;
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear?: number | undefined;
}): Promise<ResolvedSafePlaceOg> {
  const { idOrSlug, entityStore, siteConfig, referenceYear } = params;
  const place = await lookupOgPlaceEntity(entityStore, idOrSlug);
  if (!place) {
    return { status: 'missing' };
  }

  const effectiveRefYear = referenceYear ?? siteConfig.privacy.referenceYear ?? 0;
  const indexEntry = await loadPublicPlaceIndexEntry({
    entityStore,
    siteConfig,
    effectiveRefYear,
  });
  if (!indexEntry?.publicPlaceIds.has(place.id)) {
    return { status: 'redacted' };
  }

  if (indexEntry.effectiveLivingIds.size === 0) {
    return { status: 'ok', place };
  }

  const livingPattern = await compileLivingNamePatternFromStore(
    entityStore,
    siteConfig,
    effectiveRefYear,
    indexEntry.effectiveLivingIds
  );
  if (!livingPattern) {
    return { status: 'ok', place };
  }

  const scrubbedName = scrubLivingNames(place.name, livingPattern).trim();
  const scrubbedFullName = scrubLivingNames(place.full_name, livingPattern).trim();
  if (scrubbedName !== place.name.trim() || scrubbedFullName !== place.full_name.trim()) {
    return { status: 'redacted' };
  }

  const scrubbedSummary =
    typeof place.summary === 'string' ? scrubLivingNames(place.summary, livingPattern).trim() : place.summary;

  return {
    status: 'ok',
    place: {
      ...place,
      name: scrubbedName,
      full_name: scrubbedFullName,
      ...(scrubbedSummary !== undefined ? { summary: scrubbedSummary } : {}),
    },
  };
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

/**
 * Loads the compiled `data/readings.json` bundle via `assetHandler`.
 * Returns raw reading documents; callers must enforce living-person privacy checks before
 * emitting any public Open Graph metadata or cards.
 */
export async function loadReadingsBundleForOg(params: {
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin: string;
}): Promise<ReadingsBundle | null> {
  const { assetHandler, origin } = params;
  if (!assetHandler) {
    return null;
  }
  try {
    const readingsUrl = new URL('/data/readings.json', origin);
    const response = await assetHandler.fetch(new Request(readingsUrl.toString(), { method: 'GET' }));
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const raw: unknown = await response.json();
    const parsed = ReadingsBundleSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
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
}): Promise<ResolvedSafeReadingOg> {
  const { sourceId, page, assetHandler, origin, entityStore, siteConfig, referenceYear } = params;
  const safeSourceId = sanitizeOgReadingSourceId(sourceId);
  if (!safeSourceId) {
    return { status: 'missing' };
  }

  const readings = await loadReadingsBundleForOg({ assetHandler, origin });
  if (!readings) {
    return { status: 'missing' };
  }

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
    const loaded =
      typeof entityStore.loadActiveEntitiesByTypes === 'function'
        ? await entityStore.loadActiveEntitiesByTypes(['event', 'media', 'narrative'])
        : typeof entityStore.loadActiveSnapshot === 'function'
          ? await entityStore.loadActiveSnapshot()
          : null;
    if (!loaded) {
      return { status: 'redacted' };
    }

    const mappedEventIds = new Set<string>();
    for (const [eventId, sourcePages] of Object.entries(readings.event_page_map)) {
      if (sourcePages && Object.prototype.hasOwnProperty.call(sourcePages, doc.source_id)) {
        mappedEventIds.add(eventId);
      }
    }

    for (const row of loaded.entities) {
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
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly siteConfig: KinloomSiteConfig;
  readonly mode: 'private' | 'public';
  readonly clock?: Clock | undefined;
}): Promise<ResolvedPluginOgContent | null> {
  const { kind, slug, format, volume, canonicalUrl, plugins, ports, siteConfig, mode, clock } = params;
  if (!plugins || plugins.length === 0 || !ports || (kind !== 'books' && !slug.trim())) {
    return null;
  }

  const ogPlugins = plugins.filter((plugin) => typeof plugin.resolveOgContent === 'function');
  if (ogPlugins.length === 0) {
    return null;
  }

  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
  const effectiveRefYear = refYear ?? 0;

  let sharedLivingIds: ReadonlySet<string> | undefined;
  let sharedLivingPattern: RegExp | null | undefined;
  try {
    sharedLivingIds = await ports.repository.getLivingPersonIds();
    sharedLivingPattern =
      sharedLivingIds.size > 0
        ? await compileLivingNamePatternFromStore(
            ports.repository,
            siteConfig,
            effectiveRefYear,
            sharedLivingIds
          )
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
