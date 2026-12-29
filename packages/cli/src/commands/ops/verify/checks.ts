import {
  type ArchiveBundle,
  ArchiveBundleSchema,
  type CompiledLivingNameMatcher,
  collectLivingNameHitsWithMatcher,
  collectLivingNames,
  compileArchiveDual,
  compileLivingNameMatcher,
  compileLivingNamePattern,
  type DuplicateEntityCollection,
  extractLatestEdtfYear,
  fastLocaleCompare,
  filterMediaForPrivacy,
  filterNarrativesForPrivacy,
  findDuplicateEntityIds,
  getCurrentReferenceYear,
  isCanonicalVerifiedCollection,
  type LivingNameTarget,
  type MediaItem,
  MediaItemSchema,
  mayMatchLivingNameMatcher,
  type Narrative,
  NarrativeSchema,
  type Place,
  PlaceSchema,
  type PrivacyConfig,
  parseYaml,
  type RawEvent,
  RawEventSchema,
  type RawPerson,
  RawPersonSchema,
  type ResidenceSpan,
  resolveEffectiveLiving,
  resolveNarrativeMaxYear,
  type SourceRecord,
  SourceRecordSchema,
  tryValidateArchiveBundle,
} from '@kinloom/core';
import { auditBundlePrivacy } from '../shared/bundlePrivacy.js';
import type {
  LoadedVerifyArchive,
  VerifyCompileResult,
  VerifyDuplicateIdsResult,
  VerifyInvalidPlace,
  VerifyLivingNamesResult,
  VerifyPlacesResult,
  VerifySsnHit,
  VerifySsnResult,
  VerifyUnknownKeyHit,
  VerifyUnknownKeysResult,
} from './types.js';

const URL_RE = /https?:\/\/\S+/g;
const SSN_CANDIDATE_RE = /\d{3}-\d{2}-\d{4}/;
const SSN_LINE_RE = /(?<![A-Za-z0-9_/-])\d{3}-\d{2}-\d{4}(?![A-Za-z0-9_/-])/g;
const IGNORED_SSN_YAML_KEY_RE =
  /^\s*(?:-\s*)?(?:id|slug|gedcom_xref|url|file|thumb_file|portrait_url|thumb_url|source_url|photo_url)\s*:/;

function sortByIdIfNeeded<T extends { readonly id: string }>(items: readonly T[]): readonly T[] {
  for (let i = 1; i < items.length; i += 1) {
    const prev = items[i - 1];
    const curr = items[i];
    if (prev && curr && fastLocaleCompare(prev.id, curr.id) > 0) {
      return [...items].toSorted((a, b) => fastLocaleCompare(a.id, b.id));
    }
  }
  return items;
}

export function checkDuplicateEntityIds(
  archive: Pick<LoadedVerifyArchive, 'people' | 'places' | 'sources' | 'events' | 'media' | 'narratives'>
): VerifyDuplicateIdsResult {
  const duplicates = findDuplicateEntityIds(archive);
  return {
    ok: duplicates.length === 0,
    duplicates,
  };
}

interface UnknownKeyCollectionSpec {
  readonly collection: DuplicateEntityCollection;
  readonly baseName: string;
  readonly file: string;
  readonly allowedKeys: ReadonlySet<string>;
  readonly allowedByLower: ReadonlyMap<string, string>;
  readonly typoSuggestions: Readonly<Record<string, string>>;
}

function buildUnknownKeyCollectionSpec(
  collection: DuplicateEntityCollection,
  baseName: string,
  shape: Readonly<Record<string, unknown>>,
  typoSuggestions: Readonly<Record<string, string>>
): UnknownKeyCollectionSpec {
  const keys = Object.keys(shape);
  const allowedByLower = new Map<string, string>();
  for (const key of keys) {
    allowedByLower.set(key.toLowerCase(), key);
  }
  return {
    collection,
    baseName,
    file: `data/${baseName}`,
    allowedKeys: new Set(keys),
    allowedByLower,
    typoSuggestions,
  };
}

const UNKNOWN_KEY_COLLECTION_SPECS: readonly UnknownKeyCollectionSpec[] = [
  buildUnknownKeyCollectionSpec('people', 'people.yaml', RawPersonSchema.shape, {
    name: 'full_name',
    first_name: 'given_name',
    last_name: 'surname',
    birth_date: 'birth_edtf',
    death_date: 'death_edtf',
    living: 'is_living',
    portrait: 'portrait_url',
    gender: 'sex',
  }),
  buildUnknownKeyCollectionSpec('places', 'places.yaml', PlaceSchema.shape, {
    type: 'place_type',
    latitude: 'lat',
    longitude: 'lng',
    lon: 'lng',
    description: 'summary',
  }),
  buildUnknownKeyCollectionSpec('sources', 'sources.yaml', SourceRecordSchema.shape, {
    type: 'source_type',
    title: 'citation',
    link: 'url',
  }),
  buildUnknownKeyCollectionSpec('events', 'events.yaml', RawEventSchema.shape, {
    type: 'event_kind',
    kind: 'event_kind',
    date: 'edtf_date',
    date_edtf: 'edtf_date',
    description: 'summary',
    place: 'place_id',
  }),
  buildUnknownKeyCollectionSpec('media', 'media.yaml', MediaItemSchema.shape, {
    type: 'kind',
    media_type: 'kind',
    date: 'date_edtf',
    edtf_date: 'date_edtf',
    path: 'file',
    url: 'file',
    description: 'caption',
  }),
  buildUnknownKeyCollectionSpec('narratives', 'narratives.yaml', NarrativeSchema.shape, {
    markdown: 'body_md',
    body: 'body_md',
    content: 'body_md',
    text: 'body_md',
    md: 'body_md',
    date: 'date_edtf',
    edtf_date: 'date_edtf',
    type: 'kind',
    person_id: 'subject_person_id',
  }),
];

function isPlainYamlRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Inspects raw pre-filtered YAML entity files for unknown top-level keys that Zod's default
 * `.object()` parser would silently strip. Emits only file paths, entity IDs, and key names
 * (never field values) so living-person PII is never surfaced.
 */
export function checkUnknownYamlKeys(
  yamlTexts: ReadonlyArray<{ name: string; content: string }>,
  parsedCollections?: ReadonlyMap<string, unknown>
): VerifyUnknownKeysResult {
  let textByBaseName: Map<string, string> | undefined;
  const getTextByBaseName = (baseName: string): string | undefined => {
    if (!textByBaseName) {
      textByBaseName = new Map<string, string>();
      for (const file of yamlTexts) {
        const slashIdx = file.name.lastIndexOf('/');
        const name = slashIdx === -1 ? file.name : file.name.slice(slashIdx + 1);
        textByBaseName.set(name, file.content);
      }
    }
    return textByBaseName.get(baseName);
  };

  let filesChecked = 0;
  let entriesChecked = 0;
  const hits: VerifyUnknownKeyHit[] = [];

  for (const spec of UNKNOWN_KEY_COLLECTION_SPECS) {
    let parsed: unknown;
    if (parsedCollections?.has(spec.baseName)) {
      parsed = parsedCollections.get(spec.baseName);
    } else {
      const content = getTextByBaseName(spec.baseName);
      if (content === undefined) {
        continue;
      }
      parsed = parseYaml(content);
    }
    filesChecked += 1;
    if (!Array.isArray(parsed)) {
      continue;
    }
    if (isCanonicalVerifiedCollection(parsed)) {
      entriesChecked += parsed.length;
      continue;
    }
    for (let i = 0; i < parsed.length; i += 1) {
      const row = parsed[i];
      if (!isPlainYamlRecord(row)) {
        continue;
      }
      entriesChecked += 1;
      const unknownKeys: string[] = [];
      for (const key of Object.keys(row)) {
        if (!spec.allowedKeys.has(key)) {
          unknownKeys.push(key);
        }
      }
      if (unknownKeys.length === 0) {
        continue;
      }
      unknownKeys.sort(fastLocaleCompare);
      const rawId = row['id'];
      const entityId = typeof rawId === 'string' && rawId.trim().length > 0 ? rawId.trim() : `#${i + 1}`;
      for (const key of unknownKeys) {
        const lower = key.toLowerCase();
        const suggestion = spec.allowedByLower.get(lower) ?? spec.typoSuggestions[lower] ?? null;
        hits.push({
          collection: spec.collection,
          file: spec.file,
          entityId,
          key,
          suggestion,
        });
      }
    }
  }

  return {
    ok: hits.length === 0,
    filesChecked,
    entriesChecked,
    hits,
  };
}

export function formatUnknownYamlKeyError(hit: VerifyUnknownKeyHit): string {
  const hint = hit.suggestion ? ` (did you mean '${hit.suggestion}'?)` : '';
  return `${hit.file} (${hit.entityId}): unknown top-level key '${hit.key}'${hint}.`;
}

export function validatePlaceCoordinates(places: readonly Place[]): VerifyPlacesResult {
  const invalidPlaces: VerifyInvalidPlace[] = [];
  for (const place of places) {
    const { lat, lng } = place;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      invalidPlaces.push({ id: place.id, reason: `non-finite coordinates (${String(lat)}, ${String(lng)})` });
      continue;
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      invalidPlaces.push({ id: place.id, reason: `coordinates out of range (${lat}, ${lng})` });
      continue;
    }
    if (Math.abs(lat) < 1e-9 && Math.abs(lng) < 1e-9) {
      invalidPlaces.push({ id: place.id, reason: 'forbidden (0, 0) coordinates' });
    }
  }
  return {
    ok: invalidPlaces.length === 0,
    placesChecked: places.length,
    invalidPlaces,
  };
}

export function scanYamlFilesForSsns(
  files: ReadonlyArray<{ name: string; content: string }>
): VerifySsnResult {
  const hits: VerifySsnHit[] = [];

  for (const file of files) {
    if (!SSN_CANDIDATE_RE.test(file.content)) {
      continue;
    }
    const lines = file.content.replaceAll('\r\n', '\n').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i];
      if (!rawLine || !SSN_CANDIDATE_RE.test(rawLine) || IGNORED_SSN_YAML_KEY_RE.test(rawLine)) {
        continue;
      }
      const withoutUrls = rawLine.replaceAll(URL_RE, ' ');
      for (const match of withoutUrls.matchAll(SSN_LINE_RE)) {
        if (hits.length < 50) {
          hits.push({
            file: file.name,
            line: i + 1,
            match: match[0],
          });
        }
      }
    }
  }

  return {
    ok: hits.length === 0,
    filesScanned: files.length,
    hits,
  };
}

function sameSpanTuple(a: ResidenceSpan, b: ResidenceSpan): boolean {
  return (
    a.place_id === b.place_id &&
    a.time_min === b.time_min &&
    a.time_max === b.time_max &&
    a.from_event_id === b.from_event_id &&
    a.to_event_id === b.to_event_id
  );
}

export function findDuplicateResidenceSpans(bundle: ArchiveBundle, mode: 'private' | 'public'): string[] {
  const spans = bundle.residence_spans;
  if (spans.length === 0) {
    return [];
  }
  const duplicates: string[] = [];
  const seenIds = new Set<string>();
  const completedPersonIds = new Set<string>();
  let fallbackTuples: Set<string> | null = null;
  let groupPersonId = spans[0]?.person_id ?? '';
  let groupStart = 0;

  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    if (span === undefined) continue;
    if (seenIds.has(span.id)) {
      duplicates.push(`${mode}:id:${span.id}`);
    } else {
      seenIds.add(span.id);
    }

    if (fallbackTuples) {
      const tupleKey = `${span.person_id}|${span.place_id}|${span.time_min}|${span.time_max}|${span.from_event_id}|${span.to_event_id}`;
      if (fallbackTuples.has(tupleKey)) {
        duplicates.push(`${mode}:span:${span.id}(${span.person_id}@${span.place_id})`);
      } else {
        fallbackTuples.add(tupleKey);
      }
      continue;
    }

    if (span.person_id !== groupPersonId) {
      if (completedPersonIds.has(span.person_id)) {
        fallbackTuples = new Set<string>();
        for (let k = 0; k < i; k += 1) {
          const prev = spans[k];
          if (prev === undefined) continue;
          fallbackTuples.add(
            `${prev.person_id}|${prev.place_id}|${prev.time_min}|${prev.time_max}|${prev.from_event_id}|${prev.to_event_id}`
          );
        }
        const tupleKey = `${span.person_id}|${span.place_id}|${span.time_min}|${span.time_max}|${span.from_event_id}|${span.to_event_id}`;
        if (fallbackTuples.has(tupleKey)) {
          duplicates.push(`${mode}:span:${span.id}(${span.person_id}@${span.place_id})`);
        } else {
          fallbackTuples.add(tupleKey);
        }
        continue;
      }
      completedPersonIds.add(groupPersonId);
      groupPersonId = span.person_id;
      groupStart = i;
      continue;
    }

    for (let k = groupStart; k < i; k += 1) {
      const prevSpan = spans[k];
      if (prevSpan && sameSpanTuple(prevSpan, span)) {
        duplicates.push(`${mode}:span:${span.id}(${span.person_id}@${span.place_id})`);
        break;
      }
    }
  }

  return duplicates;
}

export function runDualCompileCheckWithArtifacts(
  archive: Pick<
    LoadedVerifyArchive,
    | 'people'
    | 'events'
    | 'places'
    | 'sources'
    | 'kinship'
    | 'media'
    | 'narratives'
    | 'enrichments'
    | 'siteConfig'
  >,
  options?: { skipBundleRevalidation?: boolean }
): {
  result: VerifyCompileResult;
  publicNarratives: readonly Narrative[] | undefined;
  publicMedia: readonly MediaItem[] | undefined;
  publicLivingIds: ReadonlySet<string> | undefined;
  publicLivingNameMatcher: CompiledLivingNameMatcher | undefined;
} {
  const compileBase = {
    people: archive.people,
    events: archive.events,
    places: archive.places,
    sources: archive.sources,
    kinship: archive.kinship,
    media: archive.media,
    narratives: archive.narratives,
    ...(archive.enrichments.length > 0 ? { enrichments: archive.enrichments } : {}),
    siteConfig: archive.siteConfig,
  };

  const { privateResult, publicResult } = compileArchiveDual(compileBase);

  if (!options?.skipBundleRevalidation) {
    if (!tryValidateArchiveBundle(privateResult.bundle)) {
      ArchiveBundleSchema.parse(privateResult.bundle);
    }
    if (!tryValidateArchiveBundle(publicResult.bundle)) {
      ArchiveBundleSchema.parse(publicResult.bundle);
    }
  }

  const privateLivingLeaks = auditBundlePrivacy(privateResult.bundle, 'private', archive.siteConfig.privacy);
  const publicLivingLeaks = auditBundlePrivacy(publicResult.bundle, 'public', archive.siteConfig.privacy);
  const duplicateResidenceSpans = [
    ...findDuplicateResidenceSpans(privateResult.bundle, 'private'),
    ...findDuplicateResidenceSpans(publicResult.bundle, 'public'),
  ];

  const publicPrivacyContext = publicResult.privacyContext;

  return {
    result: {
      ok:
        privateResult.reviewFlags.length === 0 &&
        publicResult.reviewFlags.length === 0 &&
        privateLivingLeaks.length === 0 &&
        publicLivingLeaks.length === 0 &&
        duplicateResidenceSpans.length === 0,
      privateCounts: privateResult.bundle.meta.counts,
      publicCounts: publicResult.bundle.meta.counts,
      privateReviewFlags: privateResult.reviewFlags,
      publicReviewFlags: publicResult.reviewFlags,
      privateLivingLeaks,
      publicLivingLeaks,
      duplicateResidenceSpans,
    },
    publicNarratives: publicResult.bundle.narratives,
    publicMedia: publicResult.bundle.media,
    publicLivingIds: publicPrivacyContext?.livingIds,
    publicLivingNameMatcher: publicPrivacyContext?.getLivingNameMatcher(),
  };
}

export function runDualCompileCheck(
  archive: Pick<
    LoadedVerifyArchive,
    | 'people'
    | 'events'
    | 'places'
    | 'sources'
    | 'kinship'
    | 'media'
    | 'narratives'
    | 'enrichments'
    | 'siteConfig'
  >
): VerifyCompileResult {
  return runDualCompileCheckWithArtifacts(archive).result;
}

export function scanPublicLivingNames(input: {
  people: readonly RawPerson[];
  events: readonly RawEvent[];
  sources: readonly SourceRecord[];
  media: readonly MediaItem[];
  narratives: readonly Narrative[];
  privacy?: Partial<PrivacyConfig> | undefined;
  precomputedPublicNarratives?: readonly Narrative[] | undefined;
  precomputedPublicMedia?: readonly MediaItem[];
  precomputedLivingIds?: ReadonlySet<string> | undefined;
  precomputedLivingNameMatcher?: CompiledLivingNameMatcher | undefined;
}): VerifyLivingNamesResult {
  let livingIds: ReadonlySet<string>;
  let livingPeople: RawPerson[] | null = null;
  let deceasedPeople: RawPerson[] | null = null;

  if (input.precomputedLivingIds !== undefined) {
    livingIds = input.precomputedLivingIds;
    if (livingIds.size === 0) {
      return { ok: true, hits: [] };
    }
  } else {
    const resolvedLivingIds = new Set<string>();
    const resolvedLivingPeople: RawPerson[] = [];
    const resolvedDeceasedPeople: RawPerson[] = [];
    const referenceYear = input.privacy?.referenceYear ?? getCurrentReferenceYear();
    for (let i = 0; i < input.people.length; i += 1) {
      const person = input.people[i];
      if (person === undefined) continue;
      if (resolveEffectiveLiving(person, input.privacy, referenceYear)) {
        resolvedLivingIds.add(person.id);
        resolvedLivingPeople.push(person);
      } else {
        resolvedDeceasedPeople.push(person);
      }
    }
    if (resolvedLivingPeople.length === 0) {
      return { ok: true, hits: [] };
    }
    livingIds = resolvedLivingIds;
    livingPeople = resolvedLivingPeople;
    deceasedPeople = resolvedDeceasedPeople;
  }

  const ensurePartitionedPeople = (): { livingPeople: RawPerson[]; deceasedPeople: RawPerson[] } => {
    if (livingPeople && deceasedPeople) {
      return { livingPeople, deceasedPeople };
    }
    const lp: RawPerson[] = [];
    const dp: RawPerson[] = [];
    for (let i = 0; i < input.people.length; i += 1) {
      const person = input.people[i];
      if (person === undefined) continue;
      if (livingIds.has(person.id)) {
        lp.push(person);
      } else {
        dp.push(person);
      }
    }
    livingPeople = lp;
    deceasedPeople = dp;
    return { livingPeople: lp, deceasedPeople: dp };
  };

  const matcher =
    input.precomputedLivingNameMatcher ??
    (() => {
      const partitioned = ensurePartitionedPeople();
      return compileLivingNameMatcher(partitioned.livingPeople, partitioned.deceasedPeople);
    })();
  if (!matcher.exactPattern && matcher.derivedRules.length === 0) {
    return { ok: true, hits: [] };
  }

  let publicNarratives: readonly Narrative[];
  if (input.precomputedPublicNarratives !== undefined) {
    publicNarratives = input.precomputedPublicNarratives;
  } else {
    const partitioned = ensurePartitionedPeople();
    const effectivePeople = [
      ...partitioned.livingPeople.map((person) => ({
        is_living: true,
        full_name: person.full_name,
        alt_names: person.alt_names,
      })),
      ...partitioned.deceasedPeople.map((person) => ({
        is_living: false,
        full_name: person.full_name,
        alt_names: person.alt_names,
      })),
    ];
    const allLivingNames = collectLivingNames(effectivePeople);
    const scrubPattern = compileLivingNamePattern(allLivingNames);
    const unlinkedNames = collectLivingNames(effectivePeople, { excludeDeceasedNamesakes: true });
    const unlinkedScrubPattern =
      unlinkedNames.length === allLivingNames.length ? scrubPattern : compileLivingNamePattern(unlinkedNames);
    publicNarratives = filterNarrativesForPrivacy(input.narratives, livingIds, scrubPattern, 'public', {
      unlinkedLivingPattern: unlinkedScrubPattern,
    });
  }

  let deathYearByPersonId: Map<string, number | null> | null = null;
  let yearMaps: {
    eventMaxYearById: Map<string, number | null>;
    sourceMaxYearById: Map<string, number | null>;
  } | null = null;

  const ensureDeathYears = (): Map<string, number | null> => {
    if (!deathYearByPersonId) {
      deathYearByPersonId = new Map<string, number | null>();
      for (let i = 0; i < input.people.length; i += 1) {
        const person = input.people[i];
        if (person === undefined) continue;
        deathYearByPersonId.set(
          person.id,
          livingIds.has(person.id) ? null : extractLatestEdtfYear(person.death_edtf)
        );
      }
    }
    return deathYearByPersonId;
  };

  const ensureEventAndSourceYears = (): {
    eventMaxYearById: Map<string, number | null>;
    sourceMaxYearById: Map<string, number | null>;
  } => {
    if (!yearMaps) {
      const eventMaxYearById = new Map<string, number | null>();
      const sourceMaxYearById = new Map<string, number | null>();
      for (let i = 0; i < input.events.length; i += 1) {
        const ev = input.events[i];
        if (ev === undefined) continue;
        const eventYear = extractLatestEdtfYear(ev.edtf_date);
        eventMaxYearById.set(ev.id, eventYear);
        const srcs = ev.sources;
        for (const src of srcs) {
          const sourceId = src.source_id;
          const prev = sourceMaxYearById.get(sourceId);
          if (prev === undefined) {
            sourceMaxYearById.set(sourceId, eventYear);
          } else if (prev !== null) {
            sourceMaxYearById.set(sourceId, eventYear === null ? null : Math.max(prev, eventYear));
          }
        }
      }
      yearMaps = { eventMaxYearById, sourceMaxYearById };
    }
    return yearMaps;
  };

  let publicMedia: readonly MediaItem[];
  if (input.precomputedPublicMedia !== undefined) {
    publicMedia = input.precomputedPublicMedia;
  } else if (input.media.length === 0) {
    publicMedia = [];
  } else {
    const peopleById = new Map<string, RawPerson>();
    for (let i = 0; i < input.people.length; i += 1) {
      const person = input.people[i];
      if (person === undefined) continue;
      const isLiv = livingIds.has(person.id);
      peopleById.set(person.id, person.is_living === isLiv ? person : { ...person, is_living: isLiv });
    }
    const eventsById = new Map<string, RawEvent>();
    for (const ev of input.events) {
      eventsById.set(ev.id, ev);
    }
    publicMedia = filterMediaForPrivacy(input.media, peopleById, eventsById, {
      stripLivingPortraits: true,
    });
  }

  const targets: LivingNameTarget[] = [];

  const matchedNarratives: Array<{
    readonly id: string;
    readonly narrative: Narrative;
    readonly titleHit: boolean;
    readonly summaryHit: boolean;
    readonly bodyHit: boolean;
  }> = [];
  for (let i = 0; i < publicNarratives.length; i += 1) {
    const narrative = publicNarratives[i];
    if (narrative === undefined) continue;
    const titleHit = Boolean(narrative.title && mayMatchLivingNameMatcher(matcher, narrative.title));
    const summaryHit = Boolean(narrative.summary && mayMatchLivingNameMatcher(matcher, narrative.summary));
    const bodyHit = Boolean(narrative.body_md && mayMatchLivingNameMatcher(matcher, narrative.body_md));
    if (!titleHit && !summaryHit && !bodyHit) {
      continue;
    }
    matchedNarratives.push({ id: narrative.id, narrative, titleHit, summaryHit, bodyHit });
  }
  for (const entry of sortByIdIfNeeded(matchedNarratives)) {
    const { narrative, titleHit, summaryHit, bodyHit } = entry;
    const narrativeMaxYear = resolveNarrativeMaxYear({
      subjectPersonId: narrative.subject_person_id,
      personIds: narrative.person_ids,
      eventIds: narrative.event_ids,
      livingIds,
      deathYearByPersonId: ensureDeathYears(),
      eventMaxYearById: ensureEventAndSourceYears().eventMaxYearById,
    });
    if (titleHit) {
      targets.push({
        location: `narrative:${narrative.id}:title`,
        text: narrative.title,
        maxYear: narrativeMaxYear,
      });
    }
    if (summaryHit && narrative.summary) {
      targets.push({
        location: `narrative:${narrative.id}:summary`,
        text: narrative.summary,
        maxYear: narrativeMaxYear,
      });
    }
    if (bodyHit) {
      targets.push({
        location: `narrative:${narrative.id}:body_md`,
        text: narrative.body_md,
        maxYear: narrativeMaxYear,
      });
    }
  }

  const matchedMedia: Array<{
    readonly id: string;
    readonly item: MediaItem;
    readonly capHit: boolean;
    readonly provHit: boolean;
    readonly transHit: boolean;
    readonly translHit: boolean;
    readonly calloutHits: NonNullable<MediaItem['callouts']>;
  }> = [];
  for (let i = 0; i < publicMedia.length; i += 1) {
    const item = publicMedia[i];
    if (item === undefined) continue;
    const capHit = Boolean(item.caption && mayMatchLivingNameMatcher(matcher, item.caption));
    const provHit = Boolean(item.provenance && mayMatchLivingNameMatcher(matcher, item.provenance));
    const transHit = Boolean(item.transcription && mayMatchLivingNameMatcher(matcher, item.transcription));
    const translHit = Boolean(item.translation && mayMatchLivingNameMatcher(matcher, item.translation));
    const calloutHits = item.callouts
      ? item.callouts.filter(
          (c) =>
            mayMatchLivingNameMatcher(matcher, c.label) ||
            Boolean(c.note && mayMatchLivingNameMatcher(matcher, c.note))
        )
      : [];
    if (!capHit && !provHit && !transHit && !translHit && calloutHits.length === 0) {
      continue;
    }
    matchedMedia.push({ id: item.id, item, capHit, provHit, transHit, translHit, calloutHits });
  }
  for (const entry of sortByIdIfNeeded(matchedMedia)) {
    const { item, capHit, provHit, transHit, translHit, calloutHits } = entry;
    const mediaMaxYear =
      extractLatestEdtfYear(item.date_edtf) ??
      (item.event_id ? (ensureEventAndSourceYears().eventMaxYearById.get(item.event_id) ?? null) : null);
    if (capHit) {
      targets.push({ location: `media:${item.id}:caption`, text: item.caption, maxYear: mediaMaxYear });
    }
    if (provHit && item.provenance) {
      targets.push({ location: `media:${item.id}:provenance`, text: item.provenance, maxYear: mediaMaxYear });
    }
    if (transHit && item.transcription) {
      targets.push({
        location: `media:${item.id}:transcription`,
        text: item.transcription,
        maxYear: mediaMaxYear,
      });
    }
    if (translHit && item.translation) {
      targets.push({
        location: `media:${item.id}:translation`,
        text: item.translation,
        maxYear: mediaMaxYear,
      });
    }
    for (const c of calloutHits) {
      const text = c.note ? `${c.label} ${c.note}` : c.label;
      targets.push({
        location: `media:${item.id}:callout:${c.id ?? c.label}`,
        text,
        maxYear: mediaMaxYear,
      });
    }
  }

  const matchedSources: Array<{
    readonly id: string;
    readonly source: SourceRecord;
    readonly citationHit: boolean;
    readonly repositoryHit: boolean;
  }> = [];
  for (let i = 0; i < input.sources.length; i += 1) {
    const source = input.sources[i];
    if (source === undefined) continue;
    const citationHit = Boolean(source.citation && mayMatchLivingNameMatcher(matcher, source.citation));
    const repositoryHit = Boolean(source.repository && mayMatchLivingNameMatcher(matcher, source.repository));
    if (!citationHit && !repositoryHit) {
      continue;
    }
    matchedSources.push({ id: source.id, source, citationHit, repositoryHit });
  }
  for (const entry of sortByIdIfNeeded(matchedSources)) {
    const { source, citationHit, repositoryHit } = entry;
    const sourceMaxYear = ensureEventAndSourceYears().sourceMaxYearById.get(source.id) ?? null;
    if (citationHit) {
      targets.push({
        location: `source:${source.id}:citation`,
        text: source.citation,
        maxYear: sourceMaxYear,
      });
    }
    if (repositoryHit && source.repository) {
      targets.push({
        location: `source:${source.id}:repository`,
        text: source.repository,
        maxYear: sourceMaxYear,
      });
    }
  }

  const matchedEvents: Array<{
    readonly id: string;
    readonly event: RawEvent;
    readonly titleHit: boolean;
    readonly summaryHit: boolean;
  }> = [];
  for (let i = 0; i < input.events.length; i += 1) {
    const event = input.events[i];
    if (event === undefined) continue;
    let hasLivingParticipant = false;
    for (const pt of event.participants) {
      if (livingIds.has(pt.person_id)) {
        hasLivingParticipant = true;
        break;
      }
    }
    if (hasLivingParticipant) {
      continue;
    }
    const titleHit = Boolean(event.title && mayMatchLivingNameMatcher(matcher, event.title));
    const summaryHit = Boolean(event.summary && mayMatchLivingNameMatcher(matcher, event.summary));
    if (!titleHit && !summaryHit) {
      continue;
    }
    matchedEvents.push({ id: event.id, event, titleHit, summaryHit });
  }
  for (const entry of sortByIdIfNeeded(matchedEvents)) {
    const { event, titleHit, summaryHit } = entry;
    const eventMaxYear = ensureEventAndSourceYears().eventMaxYearById.get(event.id) ?? null;
    if (titleHit) {
      targets.push({ location: `event:${event.id}:title`, text: event.title, maxYear: eventMaxYear });
    }
    if (summaryHit) {
      targets.push({ location: `event:${event.id}:summary`, text: event.summary, maxYear: eventMaxYear });
    }
  }

  if (targets.length === 0) {
    return { ok: true, hits: [] };
  }

  const hits = collectLivingNameHitsWithMatcher(matcher, targets);
  return { ok: hits.length === 0, hits };
}
