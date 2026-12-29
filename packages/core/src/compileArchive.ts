import { getCurrentReferenceYear, parseIsoReferenceYear } from './clock.js';
import {
  applyNarrativeEnrichments,
  collectUncitedEntityKeys,
  compareArchiveEvents,
  enrichHouseholdDescriptions,
  populateTimedEventInPlace,
  resolvePersonBranch,
} from './compile/enrichment.js';
import { compileAndAttachMedia } from './compile/mediaAndStats.js';
import {
  cloneArchiveEvent,
  cloneEvent,
  cloneKinship,
  clonePerson,
  clonePlace,
  cloneSource,
} from './compile/snapshot.js';
import type { CompileArchiveInput, CompileArchiveResult } from './compile/types.js';
import { edtfYear } from './edtf.js';
import { markTrustedArchiveBundle } from './fastCompare.js';
import { applyCitationCleanings } from './gedcom/citations.js';
import { buildPrivateLivingIdsContext } from './privacy/context.js';
import {
  applyPrivacyFilter,
  buildCompiledPrivacyContext,
  filterNarrativesForPrivacy,
  resolveEffectiveLiving,
  scrubLivingNames,
} from './privacy.js';
import {
  appendResidenceSpansForPerson,
  buildPlaceAncestors,
  getProximityPairCache,
  type ResidenceAnchor,
} from './residenceSpans.js';
import type { PrivacyConfig } from './schemas/config.js';
import type {
  ArchiveBundle,
  ArchiveEvent,
  KinshipEdge,
  Person,
  Place,
  Pronunciation,
  RawEvent,
  RawPerson,
  ResidenceSpan,
  SourceRecord,
} from './schemas/entities.js';

export {
  buildTimedEvent,
  collectUncitedEntityKeys,
  compareArchiveEvents,
  mergeEventSources,
  resolvePersonBranch,
} from './compile/enrichment.js';
export {
  type ExtractedEntityCollections,
  extractCollectionsFromEntityRows,
  extractCollectionsFromSnapshot,
} from './compile/snapshot.js';
export {
  ALLOWED_MANUAL_MEDIA_KINDS,
  type AncestryHouseholdEvent,
  type AncestryPersonRecord,
  type CompileArchiveInput,
  type CompileArchiveResult,
  type CompiledMediaOverlay,
  EVENT_HERO_MEDIA_KINDS,
  type ExtractedSnapshotCollections,
} from './compile/types.js';

interface PreparedBaseArchive {
  readonly placeAncestors: Record<string, string[]>;
  readonly preSortedTimedEvents: ArchiveEvent[];
  readonly cleanedSources: SourceRecord[];
}

const preparedBaseCache = new WeakMap<
  readonly RawEvent[],
  WeakMap<readonly Place[], WeakMap<readonly SourceRecord[], PreparedBaseArchive>>
>();

function clonePlaceAncestorsMap(src: Readonly<Record<string, readonly string[]>>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const pid in src) {
    const chain = src[pid];
    if (chain !== undefined) {
      out[pid] = chain.slice();
    }
  }
  return out;
}

function isAllLivingParticipants(
  pts: readonly { readonly person_id: string }[],
  livingIds: ReadonlySet<string>
): boolean {
  const len = pts.length;
  if (len === 0) {
    return false;
  }
  if (len === 1) {
    const pt0 = pts[0];
    return pt0 !== undefined && livingIds.has(pt0.person_id);
  }
  for (let i = 0; i < len; i += 1) {
    const pt = pts[i];
    if (pt && !livingIds.has(pt.person_id)) {
      return false;
    }
  }
  return true;
}

function clonePreparedTimedEvents(
  events: readonly ArchiveEvent[],
  dropAllLiving: boolean,
  livingIds: ReadonlySet<string>
): ArchiveEvent[] {
  const len = events.length;
  if (!dropAllLiving || livingIds.size === 0) {
    const out = new Array<ArchiveEvent>(len);
    for (let i = 0; i < len; i += 1) {
      const ev = events[i];
      if (ev) {
        out[i] = cloneArchiveEvent(ev);
      }
    }
    return out;
  }
  const out: ArchiveEvent[] = [];
  for (let i = 0; i < len; i += 1) {
    const ev = events[i];
    if (ev && !isAllLivingParticipants(ev.participants, livingIds)) {
      out.push(cloneArchiveEvent(ev));
    }
  }
  return out;
}

function resolvePrimaryPlaceId(
  firstPlace: string | undefined,
  extraPlaces: readonly string[] | undefined,
  placeCounts: Map<string, number>
): string | null {
  if (!extraPlaces) {
    return firstPlace ?? null;
  }
  const len = extraPlaces.length;
  if (len === 3) {
    const a = extraPlaces[0] ?? null;
    const b = extraPlaces[1] ?? null;
    const c = extraPlaces[2] ?? null;
    return b === c && a !== b ? b : a;
  }
  if (len === 4) {
    const a = extraPlaces[0] ?? null;
    const b = extraPlaces[1] ?? null;
    const c = extraPlaces[2] ?? null;
    const d = extraPlaces[3] ?? null;
    if (a === b || c === a) {
      return a;
    }
    if (c === b || d === b) {
      return b;
    }
    if (d === c) {
      return c;
    }
    return a;
  }
  placeCounts.clear();
  let bestCount = -1;
  let primaryPlaceId: string | null = null;
  for (let i = 0; i < len; i += 1) {
    const pid = extraPlaces[i];
    if (pid) {
      const nextCount = (placeCounts.get(pid) ?? 0) + 1;
      placeCounts.set(pid, nextCount);
      if (nextCount > bestCount) {
        bestCount = nextCount;
        primaryPlaceId = pid;
      }
    }
  }
  return primaryPlaceId;
}

function buildPreparedBaseArchiveFresh(
  events: readonly RawEvent[],
  places: readonly Place[],
  sources: readonly SourceRecord[]
): PreparedBaseArchive {
  const placesById = new Map<string, Place>();
  for (let i = 0; i < places.length; i += 1) {
    const pl = places[i];
    if (pl) {
      placesById.set(pl.id, pl);
    }
  }
  const placeAncestors = buildPlaceAncestors(placesById);

  const sourcesById = new Map<string, SourceRecord>();
  for (let i = 0; i < sources.length; i += 1) {
    const src = sources[i];
    if (src) {
      const s = cloneSource(src);
      sourcesById.set(s.id, s);
    }
  }
  const cleanedSources = [...sourcesById.values()];

  const evLen = events.length;
  const timedEvents = new Array<ArchiveEvent>(evLen);
  for (let i = 0; i < evLen; i += 1) {
    const ev = events[i];
    if (ev) {
      timedEvents[i] = populateTimedEventInPlace(cloneEvent(ev), placeAncestors);
    }
  }
  applyCitationCleanings(timedEvents, cleanedSources);
  timedEvents.sort(compareArchiveEvents);

  return {
    placeAncestors,
    preSortedTimedEvents: timedEvents,
    cleanedSources,
  };
}

function getOrBuildPreparedBaseArchive(
  events: readonly RawEvent[],
  places: readonly Place[],
  sources: readonly SourceRecord[]
): PreparedBaseArchive {
  let byPlaces = preparedBaseCache.get(events);
  if (byPlaces) {
    const existing = byPlaces.get(places)?.get(sources);
    if (existing) {
      return existing;
    }
  } else {
    byPlaces = new WeakMap();
    preparedBaseCache.set(events, byPlaces);
  }

  const prepared = buildPreparedBaseArchiveFresh(events, places, sources);

  let bySources = byPlaces.get(places);
  if (!bySources) {
    bySources = new WeakMap();
    byPlaces.set(places, bySources);
  }
  bySources.set(sources, prepared);
  return prepared;
}

export function clonePronunciationLexiconFast(
  lexicon: Readonly<Record<string, Pronunciation>>
): Record<string, Pronunciation> {
  const out: Record<string, Pronunciation> = {};
  for (const [key, entry] of Object.entries(lexicon)) {
    if (entry.variants !== undefined || entry.match_full_name_contains !== undefined) {
      out[key] = structuredClone(entry);
    } else {
      out[key] = { ...entry };
    }
  }
  return out;
}

function hasPreparedBaseBlockers(input: {
  enrichments?: readonly unknown[] | undefined;
  ancestryPeople?: readonly unknown[] | undefined;
  contextEvents?: readonly unknown[] | undefined;
  contextSources?: readonly unknown[] | undefined;
  legacyContainerSourceIds?: ReadonlySet<string> | undefined;
}): boolean {
  return Boolean(
    input.enrichments?.length ||
      input.ancestryPeople?.length ||
      input.contextEvents?.length ||
      input.contextSources?.length ||
      input.legacyContainerSourceIds?.size
  );
}

interface DualSharedPreparedContext {
  readonly prepared: PreparedBaseArchive;
  readonly consumePreparedInPlace: boolean;
  readonly preResolvedPeople: readonly RawPerson[];
  readonly preResolvedBirthYears: readonly (number | null)[];
  readonly preResolvedDeathYears: readonly (number | null)[];
  readonly sharedResidenceSpans?: readonly ResidenceSpan[] | undefined;
  onComputedPrivateSpans?:
    | ((spans: readonly ResidenceSpan[], canShareWithPublic: boolean) => void)
    | undefined;
}

function compileArchiveInternal(
  input: CompileArchiveInput,
  dualCtx?: DualSharedPreparedContext
): CompileArchiveResult {
  const {
    siteConfig,
    mode,
    generatedAt = new Date().toISOString(),
    version,
    maxRevisionId,
    resolveThumbUrl,
    mediaExists,
    legacyContainerSourceIds,
  } = input;

  const effectiveReferenceYear =
    input.referenceYear ??
    siteConfig.privacy.referenceYear ??
    parseIsoReferenceYear(generatedAt) ??
    getCurrentReferenceYear();
  const privacy: PrivacyConfig = {
    ...siteConfig.privacy,
    referenceYear: effectiveReferenceYear,
  };
  const stripLivingPortraits = mode === 'public' || privacy.stripLivingPortraits;
  const includeLivingSpans = mode === 'private' && !privacy.stripLivingResidenceSpans;

  // Stage 1: Clone inputs once at entry, assign branches, and cache deceased EDTF years.
  const pronunciationLexicon = siteConfig.pronunciations;
  let localBirthYears: (number | null)[] | null = null;
  let localDeathYears: (number | null)[] | null = null;
  let rawPeople: RawPerson[];

  if (dualCtx) {
    const srcPeople = dualCtx.preResolvedPeople;
    const len = srcPeople.length;
    rawPeople = new Array<RawPerson>(len);
    for (let i = 0; i < len; i += 1) {
      const p = srcPeople[i];
      if (p) {
        rawPeople[i] = clonePerson(p);
      }
    }
  } else {
    const len = input.people.length;
    rawPeople = new Array<RawPerson>(len);
    localBirthYears = new Array<number | null>(len);
    localDeathYears = new Array<number | null>(len);
    for (let i = 0; i < len; i += 1) {
      const person = input.people[i];
      if (!person) {
        continue;
      }
      const clone = clonePerson(person);
      clone.branch = resolvePersonBranch(clone, siteConfig);
      if (resolveEffectiveLiving(clone, privacy, effectiveReferenceYear)) {
        clone.is_living = true;
        localBirthYears[i] = null;
        localDeathYears[i] = null;
      } else {
        localBirthYears[i] = edtfYear(clone.birth_edtf);
        localDeathYears[i] = edtfYear(clone.death_edtf);
      }
      rawPeople[i] = clone;
    }
  }

  // Build shared living classification and (in public mode) compiled living-name patterns once,
  // reusing Stage 1 / compileArchiveDual's pre-resolved `is_living` flags before cloning events so
  // public mode can skip cloning all-living events that applyPrivacyFilter would immediately drop.
  const privacyContext =
    mode === 'public'
      ? buildCompiledPrivacyContext(rawPeople, 'public', {
          privacy,
          referenceYear: effectiveReferenceYear,
          preClassified: true,
        })
      : buildPrivateLivingIdsContext(rawPeople, privacy, effectiveReferenceYear);
  const livingIds = privacyContext.livingIds;
  const publicUnlinkedTextPattern = privacyContext.unlinkedEventTextPattern;
  const narrativeLivingPattern = privacyContext.livingPattern;
  const narrativeUnlinkedLivingPattern = privacyContext.unlinkedEventTextPattern;

  const placesLen = input.places.length;
  const places = new Array<Place>(placesLen);
  const placesById = new Map<string, Place>();
  for (let i = 0; i < placesLen; i += 1) {
    const place = input.places[i];
    if (place) {
      const pl = clonePlace(place);
      places[i] = pl;
      placesById.set(pl.id, pl);
    }
  }

  const kinshipLen = input.kinship.length;
  const kinship = new Array<KinshipEdge>(kinshipLen);
  for (let i = 0; i < kinshipLen; i += 1) {
    const edge = input.kinship[i];
    if (edge) {
      kinship[i] = cloneKinship(edge);
    }
  }
  const canUsePreparedBase = !hasPreparedBaseBlockers(input);

  let timedEvents: ArchiveEvent[];
  let uniqueSources: SourceRecord[];
  let placeAncestors: Record<string, string[]>;
  let enrichedHouseholdCount = 0;

  if (dualCtx && canUsePreparedBase) {
    const prepared = dualCtx.prepared;
    if (dualCtx.consumePreparedInPlace) {
      placeAncestors = prepared.placeAncestors;
      uniqueSources = prepared.cleanedSources;
      timedEvents = prepared.preSortedTimedEvents;
    } else {
      placeAncestors = clonePlaceAncestorsMap(prepared.placeAncestors);
      const srcLen = prepared.cleanedSources.length;
      uniqueSources = new Array<SourceRecord>(srcLen);
      for (let i = 0; i < srcLen; i += 1) {
        const s = prepared.cleanedSources[i];
        if (s) {
          uniqueSources[i] = cloneSource(s);
        }
      }
      timedEvents = clonePreparedTimedEvents(prepared.preSortedTimedEvents, mode === 'public', livingIds);
    }
  } else if (canUsePreparedBase) {
    const prepared = getOrBuildPreparedBaseArchive(input.events, input.places, input.sources);
    placeAncestors = clonePlaceAncestorsMap(prepared.placeAncestors);
    const srcLen = prepared.cleanedSources.length;
    uniqueSources = new Array<SourceRecord>(srcLen);
    for (let i = 0; i < srcLen; i += 1) {
      const s = prepared.cleanedSources[i];
      if (s) {
        uniqueSources[i] = cloneSource(s);
      }
    }
    timedEvents = clonePreparedTimedEvents(prepared.preSortedTimedEvents, mode === 'public', livingIds);
  } else {
    const rawEvents: RawEvent[] = input.events.map(cloneEvent);
    const sourcesById = new Map<string, SourceRecord>();
    for (const src of input.sources) {
      const s = cloneSource(src);
      sourcesById.set(s.id, s);
    }
    if (input.contextSources) {
      for (const src of input.contextSources) {
        const s = cloneSource(src);
        sourcesById.set(s.id, s);
      }
    }
    applyNarrativeEnrichments(rawEvents, input.enrichments);
    enrichedHouseholdCount = enrichHouseholdDescriptions(rawEvents, rawPeople, input.ancestryPeople);
    if (input.contextEvents) {
      for (const ev of input.contextEvents) {
        rawEvents.push(cloneEvent(ev));
      }
    }
    uniqueSources = [...sourcesById.values()];
    placeAncestors = buildPlaceAncestors(placesById);
    timedEvents = rawEvents as ArchiveEvent[];
    for (const ev of rawEvents) {
      populateTimedEventInPlace(ev, placeAncestors);
    }
    applyCitationCleanings(timedEvents, uniqueSources, legacyContainerSourceIds);
    timedEvents.sort(compareArchiveEvents);
  }

  // Stage 3: Apply living-person privacy filter before deriving residence spans so redacted events cannot leak.
  // applyPrivacyFilter only filters events and never mutates `id`, `time_min`, or `severity_rank`, so
  // `redactedEvents` strictly preserves `compareArchiveEvents` order without a redundant re-scan.
  const {
    people: redactedRawPeople,
    events: sortedEvents,
    reviewFlags,
  } = applyPrivacyFilter(rawPeople, timedEvents, [], mode, {
    privacy,
    referenceYear: effectiveReferenceYear,
    cloneInputs: false,
    sources: uniqueSources,
    privacyContext,
  });

  // Stage 4: Single pass over people & sortedEvents.
  const numPeople = redactedRawPeople.length;
  const compiledPeople = redactedRawPeople as Person[];
  const peopleById = new Map<string, Person>();
  const personIdxById = new Map<string, number>();

  for (let i = 0; i < numPeople; i += 1) {
    const p = compiledPeople[i];
    if (p) {
      peopleById.set(p.id, p);
      personIdxById.set(p.id, i);
    }
  }

  let referencedMediaEventIds: Set<string> | null = null;
  if (!input.compiledMediaOverlay && input.media && input.media.length > 0) {
    for (let i = 0; i < input.media.length; i += 1) {
      const evId = input.media[i]?.event_id;
      if (evId) {
        if (!referencedMediaEventIds) {
          referencedMediaEventIds = new Set<string>();
        }
        referencedMediaEventIds.add(evId);
      }
    }
  }

  const reuseSharedSpans = Boolean(dualCtx?.sharedResidenceSpans);
  const eventsById = new Map<string, ArchiveEvent>();
  const buildFullEventsById = Boolean(input.compiledMediaOverlay);
  const eventCounts = new Int32Array(numPeople);
  const firstPlaceByPerson = new Array<string | undefined>(numPeople);
  const secondPlaceByPerson = new Array<string | undefined>(numPeople);
  const extraPlacesByPerson = new Array<string[] | undefined>(numPeople);
  const anchorsByPersonIdx = reuseSharedSpans ? null : new Array<ResidenceAnchor[] | undefined>(numPeople);
  let hasMixedDeceasedLivingAnchor = false;
  const hasLivingSet = livingIds.size > 0;

  for (let eIdx = 0; eIdx < sortedEvents.length; eIdx += 1) {
    const ev = sortedEvents[eIdx];
    if (!ev) {
      continue;
    }
    if (buildFullEventsById || referencedMediaEventIds?.has(ev.id)) {
      eventsById.set(ev.id, ev);
    }
    const pts = ev.participants;
    const ptLen = pts.length;
    if (ptLen === 0) {
      continue;
    }
    const pt0 = pts[0];
    if (!pt0) {
      continue;
    }
    const evPlaceId = ev.place_id;
    const isAnchor =
      !reuseSharedSpans &&
      ev.event_kind === 'residence_anchor' &&
      ev.time_min !== null &&
      ev.time_max !== null &&
      Boolean(evPlaceId);

    if (ptLen === 1) {
      const idx0 = personIdxById.get(pt0.person_id);
      if (idx0 !== undefined) {
        eventCounts[idx0] = (eventCounts[idx0] ?? 0) + 1;
        if (evPlaceId) {
          const extra = extraPlacesByPerson[idx0];
          if (extra) {
            extra.push(evPlaceId);
          } else {
            const fp = firstPlaceByPerson[idx0];
            if (fp === undefined) {
              firstPlaceByPerson[idx0] = evPlaceId;
            } else {
              const sp = secondPlaceByPerson[idx0];
              if (sp === undefined) {
                secondPlaceByPerson[idx0] = evPlaceId;
              } else {
                extraPlacesByPerson[idx0] = [fp, sp, evPlaceId];
              }
            }
          }
        }
        if (anchorsByPersonIdx && isAnchor) {
          const person = compiledPeople[idx0];
          if (person && (!person.is_living || includeLivingSpans)) {
            const anchor = ev as ResidenceAnchor;
            const aList = anchorsByPersonIdx[idx0];
            if (!aList) {
              anchorsByPersonIdx[idx0] = [anchor];
            } else {
              aList.push(anchor);
            }
          }
        }
      }
      continue;
    }

    if (isAnchor && !hasMixedDeceasedLivingAnchor && hasLivingSet) {
      let sawDeceased = false;
      let sawLiving = false;
      for (let j = 0; j < ptLen; j += 1) {
        const pt = pts[j];
        if (!pt) {
          continue;
        }
        if (livingIds.has(pt.person_id)) {
          sawLiving = true;
        } else {
          sawDeceased = true;
        }
      }
      if (sawDeceased && sawLiving) {
        hasMixedDeceasedLivingAnchor = true;
      }
    }

    const recordPersonEvent = (pIdx: number): void => {
      eventCounts[pIdx] = (eventCounts[pIdx] ?? 0) + 1;
      if (evPlaceId) {
        const extra = extraPlacesByPerson[pIdx];
        if (extra) {
          extra.push(evPlaceId);
        } else {
          const fp = firstPlaceByPerson[pIdx];
          if (fp === undefined) {
            firstPlaceByPerson[pIdx] = evPlaceId;
          } else {
            const sp = secondPlaceByPerson[pIdx];
            if (sp === undefined) {
              secondPlaceByPerson[pIdx] = evPlaceId;
            } else {
              extraPlacesByPerson[pIdx] = [fp, sp, evPlaceId];
            }
          }
        }
      }
      if (anchorsByPersonIdx && isAnchor) {
        const person = compiledPeople[pIdx];
        if (person && (!person.is_living || includeLivingSpans)) {
          const anchor = ev as ResidenceAnchor;
          const aList = anchorsByPersonIdx[pIdx];
          if (!aList) {
            anchorsByPersonIdx[pIdx] = [anchor];
          } else {
            aList.push(anchor);
          }
        }
      }
    };

    const pt1 = pts[1];
    if (ptLen === 2 && pt1) {
      const id0 = pt0.person_id;
      const id1 = pt1.person_id;
      const idx0 = personIdxById.get(id0);
      if (idx0 !== undefined) {
        recordPersonEvent(idx0);
      }
      if (id1 !== id0) {
        const idx1 = personIdxById.get(id1);
        if (idx1 !== undefined) {
          recordPersonEvent(idx1);
        }
      }
      continue;
    }

    const seenInEvent = new Set<string>();
    for (let j = 0; j < ptLen; j += 1) {
      const pt = pts[j];
      if (!pt) {
        continue;
      }
      const pid = pt.person_id;
      if (seenInEvent.has(pid)) {
        continue;
      }
      seenInEvent.add(pid);
      const pIdx = personIdxById.get(pid);
      if (pIdx !== undefined) {
        recordPersonEvent(pIdx);
      }
    }
  }

  let residenceSpans: ResidenceSpan[];
  if (dualCtx?.sharedResidenceSpans) {
    const shared = dualCtx.sharedResidenceSpans;
    residenceSpans = new Array<ResidenceSpan>(shared.length);
    for (let i = 0; i < shared.length; i += 1) {
      const span = shared[i];
      if (span) {
        residenceSpans[i] = { ...span };
      }
    }
  } else {
    const pairCache = getProximityPairCache(placesById, input.places);
    residenceSpans = [];
    if (anchorsByPersonIdx) {
      for (let idx = 0; idx < numPeople; idx += 1) {
        const person = compiledPeople[idx];
        const anchors = anchorsByPersonIdx[idx];
        if (person && anchors && anchors.length > 0) {
          appendResidenceSpansForPerson(
            person.id,
            anchors,
            placesById,
            pairCache,
            residenceSpans,
            residenceSpans.length
          );
        }
      }
    }
    if (dualCtx?.onComputedPrivateSpans) {
      dualCtx.onComputedPrivateSpans(residenceSpans, !includeLivingSpans && !hasMixedDeceasedLivingAnchor);
    }
  }

  const preBirthYears = dualCtx ? dualCtx.preResolvedBirthYears : localBirthYears;
  const preDeathYears = dualCtx ? dualCtx.preResolvedDeathYears : localDeathYears;
  const placeCounts = new Map<string, number>();

  for (let pSummaryIdx = 0; pSummaryIdx < numPeople; pSummaryIdx += 1) {
    const p = compiledPeople[pSummaryIdx];
    if (!p) {
      continue;
    }
    p.birth_year =
      preBirthYears && !p.is_living ? (preBirthYears[pSummaryIdx] ?? null) : edtfYear(p.birth_edtf);
    p.death_year =
      preDeathYears && !p.is_living ? (preDeathYears[pSummaryIdx] ?? null) : edtfYear(p.death_edtf);
    p.event_count = eventCounts[pSummaryIdx] ?? 0;
    p.media_count = 0;
    p.primary_place_id = resolvePrimaryPlaceId(
      firstPlaceByPerson[pSummaryIdx],
      extraPlacesByPerson[pSummaryIdx],
      placeCounts
    );
  }

  // Stage 5: Merge, privacy-filter, and attach media, portraits, and event hero photos.
  const finalMedia = compileAndAttachMedia({
    compiledPeople,
    sortedEvents,
    peopleById,
    eventsById,
    livingIds,
    stripLivingPortraits,
    compiledMediaOverlay: input.compiledMediaOverlay,
    media: input.media,
    resolveThumbUrl,
    mediaExists,
  });

  if (publicUnlinkedTextPattern) {
    for (const pl of places) {
      if (pl.summary) {
        pl.summary = scrubLivingNames(pl.summary, publicUnlinkedTextPattern);
      }
      if (pl.photo_caption) {
        pl.photo_caption = scrubLivingNames(pl.photo_caption, publicUnlinkedTextPattern);
      }
    }
    for (const item of finalMedia) {
      if (item.caption) {
        item.caption = scrubLivingNames(item.caption, publicUnlinkedTextPattern);
      }
      if (item.provenance) {
        item.provenance = scrubLivingNames(item.provenance, publicUnlinkedTextPattern);
      }
      if (item.transcription) {
        item.transcription = scrubLivingNames(item.transcription, publicUnlinkedTextPattern);
      }
      if (item.translation) {
        item.translation = scrubLivingNames(item.translation, publicUnlinkedTextPattern);
      }
      if (item.callouts) {
        for (const callout of item.callouts) {
          callout.label = scrubLivingNames(callout.label, publicUnlinkedTextPattern);
          if (callout.note) {
            callout.note = scrubLivingNames(callout.note, publicUnlinkedTextPattern);
          }
        }
      }
    }
  }

  const narratives = input.narratives
    ? filterNarrativesForPrivacy(input.narratives, livingIds, narrativeLivingPattern, mode, {
        cloneInputs: true,
        unlinkedLivingPattern: narrativeUnlinkedLivingPattern,
      })
    : undefined;

  if (narratives) {
    for (const n of narratives) {
      if (n.subject_person_id && !peopleById.has(n.subject_person_id)) {
        reviewFlags.push(`[${n.id}] references unknown subject_person_id '${n.subject_person_id}'.`);
      }
    }
  }

  const uncitedKeys = collectUncitedEntityKeys({
    people: compiledPeople,
    events: sortedEvents,
    places,
    sources: uniqueSources,
    media: finalMedia,
    narratives,
  });

  const bundle: ArchiveBundle = {
    meta: {
      ...(version ? { version } : {}),
      build_mode: mode,
      generated_at: generatedAt,
      ...(maxRevisionId !== undefined ? { max_revision_id: maxRevisionId } : {}),
      ...(uncitedKeys.length > 0 ? { uncited_entity_keys: uncitedKeys } : {}),
      counts: {
        people: compiledPeople.length,
        living_redacted: livingIds.size,
        events: sortedEvents.length,
        residence_spans: residenceSpans.length,
        places: places.length,
        sources: uniqueSources.length,
        media: finalMedia.length,
        ...(narratives !== undefined ? { narratives: narratives.length } : {}),
      },
    },
    media: finalMedia,
    people: compiledPeople,
    events: sortedEvents,
    residence_spans: residenceSpans,
    places,
    place_ancestors: placeAncestors,
    kinship,
    sources: uniqueSources,
    ...(narratives !== undefined ? { narratives } : {}),
    ...(pronunciationLexicon && Object.keys(pronunciationLexicon).length > 0
      ? { pronunciations: clonePronunciationLexiconFast(pronunciationLexicon) }
      : {}),
  };

  markTrustedArchiveBundle(bundle);

  return {
    bundle,
    reviewFlags,
    enrichedHouseholdCount,
    ...(mode === 'public' ? { privacyContext } : {}),
  };
}

/**
 * Compiles raw archive collections into a validated, privacy-filtered {@link ArchiveBundle}.
 *
 * @remarks
 * Clones caller inputs once at entry and executes {@link applyPrivacyFilter} before deriving
 * residence spans so redacted living-person events never leak into compiled spans or media.
 *
 * @param input - Raw people, events, places, kinship, sources, site configuration, and `mode`.
 * @returns {@link CompileArchiveResult} containing the compiled `bundle`, `reviewFlags`, and stats.
 *
 * @example
 * ```ts
 * const { bundle, reviewFlags } = compileArchive({
 *   siteConfig,
 *   mode: 'public',
 *   referenceYear: 2026,
 *   people,
 *   events,
 *   places,
 *   kinship,
 *   sources,
 * });
 * ```
 */
export function compileArchive(input: CompileArchiveInput): CompileArchiveResult {
  return compileArchiveInternal(input);
}

/**
 * Compiles both `'private'` and `'public'` bundles from one base input without mutating inputs.
 *
 * @remarks
 * Shares pre-sorted timed events, citation cleanings, living-status resolution, and
 * deceased-only residence spans between both outputs while enforcing strict `'public'`
 * living-person redaction on `publicResult`.
 *
 * @param baseInput - Archive compilation input excluding `mode`.
 * @returns Object containing both `privateResult` and `publicResult`.
 */
export function compileArchiveDual(baseInput: Omit<CompileArchiveInput, 'mode'>): {
  privateResult: CompileArchiveResult;
  publicResult: CompileArchiveResult;
} {
  if (hasPreparedBaseBlockers(baseInput)) {
    return {
      privateResult: compileArchiveInternal({ ...baseInput, mode: 'private' }),
      publicResult: compileArchiveInternal({ ...baseInput, mode: 'public' }),
    };
  }

  const generatedAt = baseInput.generatedAt ?? new Date().toISOString();
  const effectiveReferenceYear =
    baseInput.referenceYear ??
    baseInput.siteConfig.privacy.referenceYear ??
    parseIsoReferenceYear(generatedAt) ??
    getCurrentReferenceYear();
  const privacy: PrivacyConfig = {
    ...baseInput.siteConfig.privacy,
    referenceYear: effectiveReferenceYear,
  };

  const preResolvedPeople: RawPerson[] = [];
  const preResolvedBirthYears: (number | null)[] = [];
  const preResolvedDeathYears: (number | null)[] = [];
  for (const person of baseInput.people) {
    const clone = clonePerson(person);
    clone.branch = resolvePersonBranch(clone, baseInput.siteConfig);
    if (resolveEffectiveLiving(clone, privacy, effectiveReferenceYear)) {
      clone.is_living = true;
    }
    preResolvedPeople.push(clone);
    preResolvedBirthYears.push(clone.is_living ? null : edtfYear(clone.birth_edtf));
    preResolvedDeathYears.push(clone.is_living ? null : edtfYear(clone.death_edtf));
  }

  const cachedPrepared = preparedBaseCache
    .get(baseInput.events)
    ?.get(baseInput.places)
    ?.get(baseInput.sources);
  const prepared =
    cachedPrepared ?? buildPreparedBaseArchiveFresh(baseInput.events, baseInput.places, baseInput.sources);

  let sharedSpansForPublic: readonly ResidenceSpan[] | undefined;
  const privateResult = compileArchiveInternal(
    { ...baseInput, generatedAt, mode: 'private' },
    {
      prepared,
      consumePreparedInPlace: false,
      preResolvedPeople,
      preResolvedBirthYears,
      preResolvedDeathYears,
      onComputedPrivateSpans: (spans, canShare) => {
        if (canShare) {
          sharedSpansForPublic = spans;
        }
      },
    }
  );

  const publicResult = compileArchiveInternal(
    { ...baseInput, generatedAt, mode: 'public' },
    {
      prepared,
      consumePreparedInPlace: !cachedPrepared,
      preResolvedPeople,
      preResolvedBirthYears,
      preResolvedDeathYears,
      sharedResidenceSpans: sharedSpansForPublic,
    }
  );

  return { privateResult, publicResult };
}
