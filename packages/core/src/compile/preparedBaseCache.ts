import { getCurrentReferenceYear, parseIsoReferenceYear } from '../clock.js';
import { edtfYear } from '../edtf.js';
import { applyCitationCleanings } from '../gedcom/citations.js';
import { resolveEffectiveLiving } from '../privacy.js';
import { buildPlaceAncestors } from '../residenceSpans.js';
import type { KinloomSiteConfig, PrivacyConfig } from '../schemas/config.js';
import type {
  ArchiveEvent,
  KinshipEdge,
  Place,
  RawEvent,
  RawPerson,
  ResidenceSpan,
  SourceRecord,
} from '../schemas/entities.js';
import {
  applyNarrativeEnrichments,
  compareArchiveEvents,
  enrichHouseholdDescriptions,
  populateTimedEventInPlace,
  resolvePersonBranch,
} from './enrichment.js';
import {
  cloneArchiveEvent,
  cloneEvent,
  cloneKinship,
  clonePerson,
  clonePlace,
  cloneSource,
} from './snapshot.js';
import type { CompileArchiveInput } from './types.js';

export interface PreparedBaseArchive {
  readonly placeAncestors: Record<string, string[]>;
  readonly preSortedTimedEvents: ArchiveEvent[];
  readonly cleanedSources: SourceRecord[];
}

export interface DualSharedPreparedContext {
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

export interface PreparedPeopleStage1 {
  readonly rawPeople: RawPerson[];
  readonly birthYears: (number | null)[];
  readonly deathYears: (number | null)[];
}

export interface ClonedPlacesAndKinship {
  readonly places: Place[];
  readonly placesById: Map<string, Place>;
  readonly kinship: KinshipEdge[];
}

export interface PreparedStage2Collections {
  readonly timedEvents: ArchiveEvent[];
  readonly uniqueSources: SourceRecord[];
  readonly placeAncestors: Record<string, string[]>;
  readonly enrichedHouseholdCount: number;
}

const preparedBaseCache = new WeakMap<
  readonly RawEvent[],
  WeakMap<readonly Place[], WeakMap<readonly SourceRecord[], PreparedBaseArchive>>
>();

function clonePlaceAncestorsMap(src: Readonly<Record<string, readonly string[]>>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [pid, chain] of Object.entries(src)) {
    out[pid] = chain.slice();
  }
  return out;
}

function isAllLivingParticipants(
  pts: readonly { readonly person_id: string }[],
  livingIds: ReadonlySet<string>
): boolean {
  if (pts.length === 0) {
    return false;
  }
  for (const pt of pts) {
    if (!livingIds.has(pt.person_id)) {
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
  if (!dropAllLiving || livingIds.size === 0) {
    const out = new Array<ArchiveEvent>(events.length);
    let i = 0;
    for (const ev of events) {
      out[i] = cloneArchiveEvent(ev);
      i += 1;
    }
    return out;
  }
  const out: ArchiveEvent[] = [];
  for (const ev of events) {
    if (!isAllLivingParticipants(ev.participants, livingIds)) {
      out.push(cloneArchiveEvent(ev));
    }
  }
  return out;
}

export function buildPreparedBaseArchiveFresh(
  events: readonly RawEvent[],
  places: readonly Place[],
  sources: readonly SourceRecord[]
): PreparedBaseArchive {
  const placesById = new Map<string, Place>();
  for (const pl of places) {
    placesById.set(pl.id, pl);
  }
  const placeAncestors = buildPlaceAncestors(placesById);

  const sourcesById = new Map<string, SourceRecord>();
  for (const src of sources) {
    const s = cloneSource(src);
    sourcesById.set(s.id, s);
  }
  const cleanedSources = [...sourcesById.values()];

  const timedEvents = new Array<ArchiveEvent>(events.length);
  let evIdx = 0;
  for (const ev of events) {
    timedEvents[evIdx] = populateTimedEventInPlace(cloneEvent(ev), placeAncestors);
    evIdx += 1;
  }
  applyCitationCleanings(timedEvents, cleanedSources);
  timedEvents.sort(compareArchiveEvents);

  return {
    placeAncestors,
    preSortedTimedEvents: timedEvents,
    cleanedSources,
  };
}

export function getCachedPreparedBaseArchive(
  events: readonly RawEvent[],
  places: readonly Place[],
  sources: readonly SourceRecord[]
): PreparedBaseArchive | undefined {
  return preparedBaseCache.get(events)?.get(places)?.get(sources);
}

export function getOrBuildPreparedBaseArchive(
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

export function hasPreparedBaseBlockers(input: {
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

export function resolveEffectivePrivacy(
  siteConfig: KinloomSiteConfig,
  generatedAt: string,
  referenceYear?: number | undefined
): { readonly effectiveReferenceYear: number; readonly privacy: PrivacyConfig } {
  const effectiveReferenceYear =
    referenceYear ??
    siteConfig.privacy.referenceYear ??
    parseIsoReferenceYear(generatedAt) ??
    getCurrentReferenceYear();
  const privacy: PrivacyConfig = {
    ...siteConfig.privacy,
    referenceYear: effectiveReferenceYear,
  };
  return { effectiveReferenceYear, privacy };
}

export function preparePeopleStage1(
  people: readonly RawPerson[],
  siteConfig: KinloomSiteConfig,
  privacy: PrivacyConfig,
  effectiveReferenceYear: number
): PreparedPeopleStage1 {
  const len = people.length;
  const rawPeople = new Array<RawPerson>(len);
  const birthYears = new Array<number | null>(len);
  const deathYears = new Array<number | null>(len);
  let i = 0;
  for (const person of people) {
    const clone = clonePerson(person);
    clone.branch = resolvePersonBranch(clone, siteConfig);
    if (resolveEffectiveLiving(clone, privacy, effectiveReferenceYear)) {
      clone.is_living = true;
      birthYears[i] = null;
      deathYears[i] = null;
    } else {
      birthYears[i] = edtfYear(clone.birth_edtf);
      deathYears[i] = edtfYear(clone.death_edtf);
    }
    rawPeople[i] = clone;
    i += 1;
  }
  return { rawPeople, birthYears, deathYears };
}

export function resolveStage1People(
  people: readonly RawPerson[],
  siteConfig: KinloomSiteConfig,
  privacy: PrivacyConfig,
  effectiveReferenceYear: number,
  dualCtx?: DualSharedPreparedContext | undefined
): {
  readonly rawPeople: RawPerson[];
  readonly preBirthYears: readonly (number | null)[];
  readonly preDeathYears: readonly (number | null)[];
} {
  if (dualCtx) {
    const srcPeople = dualCtx.preResolvedPeople;
    const rawPeople = new Array<RawPerson>(srcPeople.length);
    let i = 0;
    for (const p of srcPeople) {
      rawPeople[i] = clonePerson(p);
      i += 1;
    }
    return {
      rawPeople,
      preBirthYears: dualCtx.preResolvedBirthYears,
      preDeathYears: dualCtx.preResolvedDeathYears,
    };
  }
  const { rawPeople, birthYears, deathYears } = preparePeopleStage1(
    people,
    siteConfig,
    privacy,
    effectiveReferenceYear
  );
  return { rawPeople, preBirthYears: birthYears, preDeathYears: deathYears };
}

export function clonePlacesAndKinship(
  rawPlaces: readonly Place[],
  rawKinship: readonly KinshipEdge[]
): ClonedPlacesAndKinship {
  const places = new Array<Place>(rawPlaces.length);
  const placesById = new Map<string, Place>();
  let pIdx = 0;
  for (const place of rawPlaces) {
    const pl = clonePlace(place);
    places[pIdx] = pl;
    placesById.set(pl.id, pl);
    pIdx += 1;
  }

  const kinship = new Array<KinshipEdge>(rawKinship.length);
  let kIdx = 0;
  for (const edge of rawKinship) {
    kinship[kIdx] = cloneKinship(edge);
    kIdx += 1;
  }

  return { places, placesById, kinship };
}

function cloneSourceList(sources: readonly SourceRecord[]): SourceRecord[] {
  const out = new Array<SourceRecord>(sources.length);
  let i = 0;
  for (const s of sources) {
    out[i] = cloneSource(s);
    i += 1;
  }
  return out;
}

export function prepareStage2Collections(params: {
  readonly input: CompileArchiveInput;
  readonly rawPeople: RawPerson[];
  readonly placesById: ReadonlyMap<string, Place>;
  readonly livingIds: ReadonlySet<string>;
  readonly dualCtx?: DualSharedPreparedContext | undefined;
}): PreparedStage2Collections {
  const { input, rawPeople, placesById, livingIds, dualCtx } = params;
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
      uniqueSources = cloneSourceList(prepared.cleanedSources);
      timedEvents = clonePreparedTimedEvents(
        prepared.preSortedTimedEvents,
        input.mode === 'public',
        livingIds
      );
    }
  } else if (canUsePreparedBase) {
    const prepared = getOrBuildPreparedBaseArchive(input.events, input.places, input.sources);
    placeAncestors = clonePlaceAncestorsMap(prepared.placeAncestors);
    uniqueSources = cloneSourceList(prepared.cleanedSources);
    timedEvents = clonePreparedTimedEvents(prepared.preSortedTimedEvents, input.mode === 'public', livingIds);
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
    applyCitationCleanings(timedEvents, uniqueSources, input.legacyContainerSourceIds);
    timedEvents.sort(compareArchiveEvents);
  }

  return {
    timedEvents,
    uniqueSources,
    placeAncestors,
    enrichedHouseholdCount,
  };
}
