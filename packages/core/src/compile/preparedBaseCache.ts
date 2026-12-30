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

export function buildPreparedBaseArchiveFresh(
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
  for (let i = 0; i < len; i += 1) {
    const person = people[i];
    if (!person) {
      continue;
    }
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
    const len = srcPeople.length;
    const rawPeople = new Array<RawPerson>(len);
    for (let i = 0; i < len; i += 1) {
      const p = srcPeople[i];
      if (p) {
        rawPeople[i] = clonePerson(p);
      }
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
  const placesLen = rawPlaces.length;
  const places = new Array<Place>(placesLen);
  const placesById = new Map<string, Place>();
  for (let i = 0; i < placesLen; i += 1) {
    const place = rawPlaces[i];
    if (place) {
      const pl = clonePlace(place);
      places[i] = pl;
      placesById.set(pl.id, pl);
    }
  }

  const kinshipLen = rawKinship.length;
  const kinship = new Array<KinshipEdge>(kinshipLen);
  for (let i = 0; i < kinshipLen; i += 1) {
    const edge = rawKinship[i];
    if (edge) {
      kinship[i] = cloneKinship(edge);
    }
  }

  return { places, placesById, kinship };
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
      const srcLen = prepared.cleanedSources.length;
      uniqueSources = new Array<SourceRecord>(srcLen);
      for (let i = 0; i < srcLen; i += 1) {
        const s = prepared.cleanedSources[i];
        if (s) {
          uniqueSources[i] = cloneSource(s);
        }
      }
      timedEvents = clonePreparedTimedEvents(
        prepared.preSortedTimedEvents,
        input.mode === 'public',
        livingIds
      );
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
