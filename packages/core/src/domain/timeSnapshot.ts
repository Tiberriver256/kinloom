import { getCurrentReferenceYear } from '../clock.js';
import type { AnchorYearConfig } from '../schemas/config.js';
import type {
  ArchiveBundle,
  ArchiveEvent,
  ConfidenceTier,
  Person,
  Place,
  ResidenceSpan,
} from '../schemas/entities.js';
import { DEFAULT_ANCHOR_YEARS } from '../schemas/pureHelpers.js';
import { buildPersonThumbMap } from './personThumbs.js';
import {
  buildPlacesDirectory,
  classifyPlaceStage,
  type PlaceDirectoryEntry,
  resolveCanonicalPlace,
  resolveKnownCanonicalPlace,
} from './placesDirectory.js';

export {
  buildPersonThumbMap,
  buildPlacesDirectory,
  classifyPlaceStage,
  type PlaceDirectoryEntry,
  resolveCanonicalPlace,
};

export interface TimePersonEntry {
  person: Person;
  age: number | null;
  place: Place | null;
  tier: ConfidenceTier | 'Unlocated';
  activityTitle: string;
  activityNote: string;
  nearestEventId: string | null;
  exactYearMatch: boolean;
}

export interface TimePlaceLane {
  place: Place;
  people: TimePersonEntry[];
  localEvents: ArchiveEvent[];
}

export interface TimeSnapshot {
  year: number;
  totalAlive: number;
  locatedCount: number;
  unlocatedCount: number;
  lanes: TimePlaceLane[];
  unlocatedPeople: TimePersonEntry[];
  macroEvents: ArchiveEvent[];
}

export interface SuggestedYearMarker {
  year: number;
  label: string;
  aliveCount: number;
  locatedCount: number;
}

const MAX_INFERRED_GAP_YEARS = 6;
const MAX_POSSIBLE_GAP_YEARS = 15;
const MS_PER_DAY = 86_400_000;
const DEFAULT_MAX_LIFESPAN = 82;
const DEFAULT_LOOKBACK_WHEN_NO_BIRTH = 72;

const SPAN_TIER_RANK: Readonly<Record<ConfidenceTier, number>> = {
  Confirmed: 0,
  Inferred: 1,
  Possible: 2,
};

const ENTRY_TIER_ORDER: Readonly<Record<TimePersonEntry['tier'], number>> = {
  Confirmed: 0,
  Inferred: 1,
  Possible: 2,
  Unlocated: 3,
};

const TIME_LANE_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const DEFAULT_COLLATOR = new Intl.Collator(undefined);

function epochDaysToDate(epochDays: number): Date {
  return new Date(epochDays * MS_PER_DAY);
}

/**
 * Computes the inclusive `[startYear, endYear]` alive-year interval for a person,
 * or `null` when no alive interval can be derived or the interval is empty.
 *
 * Living-person privacy: accepts raw or pre-filtered `Person` records and
 * excludes redacted living people (`is_living && full_name === 'Living'`) by
 * returning `null`.
 */
export function getPersonAliveYearBounds(
  person: Person,
  minEventYear: number | null = null,
  maxEventYear: number | null = null,
  referenceYear = getCurrentReferenceYear()
): readonly [number, number] | null {
  if (person.is_living && person.full_name === 'Living') {
    return null;
  }
  if (!Number.isSafeInteger(referenceYear)) {
    return null;
  }
  const b = person.birth_year;
  const d = person.death_year;
  let startYear: number;
  let endYear: number;
  if (b !== null && d !== null) {
    if (!Number.isSafeInteger(b) || !Number.isSafeInteger(d)) {
      return null;
    }
    startYear = b;
    endYear = d;
  } else if (b !== null) {
    if (!Number.isSafeInteger(b)) {
      return null;
    }
    startYear = b;
    endYear = Math.min(referenceYear, b + DEFAULT_MAX_LIFESPAN);
  } else if (d !== null) {
    if (!Number.isSafeInteger(d)) {
      return null;
    }
    startYear = d - DEFAULT_LOOKBACK_WHEN_NO_BIRTH;
    endYear = d;
  } else if (minEventYear !== null && maxEventYear !== null) {
    if (!Number.isSafeInteger(minEventYear) || !Number.isSafeInteger(maxEventYear)) {
      return null;
    }
    startYear = minEventYear - 5;
    endYear = maxEventYear + 5;
  } else {
    return null;
  }
  if (!Number.isSafeInteger(startYear) || !Number.isSafeInteger(endYear) || startYear > endYear) {
    return null;
  }
  return [startYear, endYear];
}

function isPersonAliveFromBounds(
  person: Person,
  year: number,
  minEventYear: number | null,
  maxEventYear: number | null,
  referenceYear: number
): boolean {
  if (!Number.isFinite(year)) {
    return false;
  }
  const bounds = getPersonAliveYearBounds(person, minEventYear, maxEventYear, referenceYear);
  return bounds !== null && year >= bounds[0] && year <= bounds[1];
}

export function isPersonAliveInYear(
  person: Person,
  year: number,
  personEventYears?: readonly number[],
  referenceYear = getCurrentReferenceYear()
): boolean {
  if (person.is_living && person.full_name === 'Living') {
    return false;
  }
  if (!Number.isFinite(year) || !Number.isSafeInteger(referenceYear)) {
    return false;
  }
  let minY: number | null = null;
  let maxY: number | null = null;
  if (person.birth_year === null && person.death_year === null && personEventYears) {
    for (const y of personEventYears) {
      if (!Number.isSafeInteger(y)) {
        continue;
      }
      if (minY === null || y < minY) {
        minY = y;
      }
      if (maxY === null || y > maxY) {
        maxY = y;
      }
    }
  }
  return isPersonAliveFromBounds(person, year, minY, maxY, referenceYear);
}

function extractFirstSentence(raw: string): string {
  const len = raw.length;
  for (let i = 0; i < len - 1; i += 1) {
    const ch = raw.charCodeAt(i);
    if (ch === 46 || ch === 33 || ch === 63) {
      const next = raw.charCodeAt(i + 1);
      if (next === 32 || next === 9 || next === 10 || next === 13) {
        return raw.slice(0, i + 1);
      }
    }
  }
  return raw;
}

function startsWithArchivalResidencePrefix(s: string): boolean {
  return (
    s.length > 32 &&
    s.slice(0, 32).toLowerCase() === 'archival residence record places' &&
    /\s/.test(s.charAt(32))
  );
}

function summarizeActivity(
  ev: ArchiveEvent,
  personName: string,
  personNameLower: string,
  fallbackPlaceName?: string
): { title: string; note: string } {
  let title = (ev.title || 'Recorded milestone').trim();
  if (
    title.length > personName.length + 1 &&
    title.charCodeAt(personName.length) === 32 &&
    title.slice(0, personName.length).toLowerCase() === personNameLower
  ) {
    const rest = title.slice(personName.length + 1).trim();
    if (rest.length > 3) {
      title = rest.charAt(0).toUpperCase() + rest.slice(1);
    }
  }
  const raw = (ev.summary || '').trim();
  if (!raw) {
    return {
      title,
      note: fallbackPlaceName ? `Recorded in ${fallbackPlaceName}.` : '',
    };
  }
  if (startsWithArchivalResidencePrefix(raw)) {
    return {
      title: fallbackPlaceName ? `Resided in ${fallbackPlaceName}` : title,
      note: ev.display_date
        ? `Documented by ${ev.display_date} residence record.`
        : 'Documented residence record.',
    };
  }
  const firstSentence = extractFirstSentence(raw);
  const clipped = firstSentence.length > 130 ? `${firstSentence.slice(0, 127).trimEnd()}…` : firstSentence;
  return { title, note: clipped };
}

export function compareTimeLanes(a: TimePlaceLane, b: TimePlaceLane): number {
  return (
    TIME_LANE_COLLATOR.compare(a.place.name, b.place.name) ||
    TIME_LANE_COLLATOR.compare(a.place.full_name, b.place.full_name)
  );
}

interface VerifiedTimedSpan {
  readonly span: ResidenceSpan;
  readonly startYear: number;
  readonly endYear: number;
}

interface IndexedLocalEvent {
  readonly event: ArchiveEvent;
  readonly placeId: string;
  readonly year: number;
}

interface IndexedTimePerson {
  readonly person: Person;
  readonly nameLower: string;
  readonly events: readonly ArchiveEvent[];
  readonly spans: readonly VerifiedTimedSpan[];
  readonly minEventYear: number | null;
  readonly maxEventYear: number | null;
}

interface IndexedMacroEvent {
  readonly event: ArchiveEvent;
  readonly year: number;
  readonly isContextSpan: boolean;
  readonly spanStartYear: number;
  readonly spanEndYear: number;
}

interface CompiledTimeIndex {
  readonly peopleRef: ArchiveBundle['people'];
  readonly eventsRef: ArchiveBundle['events'];
  readonly spansRef: ArchiveBundle['residence_spans'];
  readonly ancestorsRef: ArchiveBundle['place_ancestors'];
  readonly indexedPeople: readonly IndexedTimePerson[];
  readonly localAndStateEvents: readonly IndexedLocalEvent[];
  readonly macroEvents: readonly IndexedMacroEvent[];
  readonly ancestorSetByPlaceId: Map<string, ReadonlySet<string>>;
  readonly suggestedByPlaces: WeakMap<
    ReadonlyMap<string, Place>,
    Map<readonly AnchorYearConfig[], readonly SuggestedYearMarker[]>
  >;
}

const timeIndexCache = new WeakMap<ArchiveBundle, CompiledTimeIndex>();

function buildTimeIndex(bundle: ArchiveBundle): CompiledTimeIndex {
  const eventsByPerson = new Map<string, ArchiveEvent[]>();
  const localAndStateEvents: IndexedLocalEvent[] = [];
  const macroEvents: IndexedMacroEvent[] = [];

  for (const ev of bundle.events) {
    const scope = ev.scope;
    if (scope === 'personal' || scope === 'family') {
      for (const pt of ev.participants) {
        const pid = pt.person_id;
        let list = eventsByPerson.get(pid);
        if (!list) {
          list = [ev];
          eventsByPerson.set(pid, list);
        } else {
          list.push(ev);
        }
      }
    } else if ((scope === 'local' || scope === 'state') && ev.place_id !== null && ev.year !== null) {
      localAndStateEvents.push({ event: ev, placeId: ev.place_id, year: ev.year });
    } else if ((scope === 'national' || scope === 'global') && ev.year !== null) {
      if (ev.event_kind === 'context_span' && ev.time_min !== null && ev.time_max !== null) {
        macroEvents.push({
          event: ev,
          year: ev.year,
          isContextSpan: true,
          spanStartYear: epochDaysToDate(ev.time_min).getUTCFullYear(),
          spanEndYear: epochDaysToDate(ev.time_max).getUTCFullYear(),
        });
      } else {
        macroEvents.push({
          event: ev,
          year: ev.year,
          isContextSpan: false,
          spanStartYear: ev.year,
          spanEndYear: ev.year,
        });
      }
    }
  }

  const spansByPerson = new Map<string, VerifiedTimedSpan[]>();
  for (const span of bundle.residence_spans) {
    if (span.start_year === null || span.end_year === null) {
      continue;
    }
    const entry: VerifiedTimedSpan = {
      span,
      startYear: span.start_year,
      endYear: span.end_year,
    };
    let list = spansByPerson.get(span.person_id);
    if (!list) {
      list = [entry];
      spansByPerson.set(span.person_id, list);
    } else {
      list.push(entry);
    }
  }

  for (const list of spansByPerson.values()) {
    if (list.length > 1) {
      list.sort((a, b) => {
        const rd = SPAN_TIER_RANK[a.span.confidence_tier] - SPAN_TIER_RANK[b.span.confidence_tier];
        if (rd !== 0) {
          return rd;
        }
        return a.endYear - a.startYear - (b.endYear - b.startYear);
      });
    }
  }

  const emptyEvents: readonly ArchiveEvent[] = [];
  const emptySpans: readonly VerifiedTimedSpan[] = [];
  const indexedPeople: IndexedTimePerson[] = [];

  for (const person of bundle.people) {
    if (person.is_living && person.full_name === 'Living') {
      continue;
    }
    const pEvents = eventsByPerson.get(person.id) ?? emptyEvents;
    const pSpans = spansByPerson.get(person.id) ?? emptySpans;
    let minEventYear: number | null = null;
    let maxEventYear: number | null = null;
    if (person.birth_year === null && person.death_year === null && pEvents.length > 0) {
      for (const pev of pEvents) {
        const y = pev.year;
        if (y !== null) {
          if (minEventYear === null || y < minEventYear) {
            minEventYear = y;
          }
          if (maxEventYear === null || y > maxEventYear) {
            maxEventYear = y;
          }
        }
      }
    }
    indexedPeople.push({
      person,
      nameLower: person.full_name.toLowerCase(),
      events: pEvents,
      spans: pSpans,
      minEventYear,
      maxEventYear,
    });
  }

  return {
    peopleRef: bundle.people,
    eventsRef: bundle.events,
    spansRef: bundle.residence_spans,
    ancestorsRef: bundle.place_ancestors,
    indexedPeople,
    localAndStateEvents,
    macroEvents,
    ancestorSetByPlaceId: new Map(),
    suggestedByPlaces: new WeakMap(),
  };
}

function getOrBuildTimeIndex(bundle: ArchiveBundle): CompiledTimeIndex {
  const cached = timeIndexCache.get(bundle);
  if (
    cached &&
    cached.peopleRef === bundle.people &&
    cached.eventsRef === bundle.events &&
    cached.spansRef === bundle.residence_spans &&
    cached.ancestorsRef === bundle.place_ancestors
  ) {
    return cached;
  }
  const built = buildTimeIndex(bundle);
  timeIndexCache.set(bundle, built);
  return built;
}

function getPlaceAncestorSet(index: CompiledTimeIndex, placeId: string): ReadonlySet<string> {
  let set = index.ancestorSetByPlaceId.get(placeId);
  if (!set) {
    const chain = index.ancestorsRef[placeId];
    set = chain ? new Set<string>([placeId, ...chain]) : new Set<string>([placeId]);
    index.ancestorSetByPlaceId.set(placeId, set);
  }
  return set;
}

function findBestNearbyPlacedEvent(
  pEvents: readonly ArchiveEvent[],
  year: number,
  placesById: ReadonlyMap<string, Place>
): ArchiveEvent | null {
  let bestEv: ArchiveEvent | null = null;
  let bestDiff = Infinity;
  for (const ev of pEvents) {
    if (ev.year === null || !ev.place_id || !placesById.has(ev.place_id)) {
      continue;
    }
    const diff = Math.abs(ev.year - year);
    const weighted = diff + (ev.year > year ? 0.25 : 0);
    if (diff <= MAX_POSSIBLE_GAP_YEARS && weighted < bestDiff) {
      bestDiff = weighted;
      bestEv = ev;
    }
  }
  return bestEv;
}

function pushLocatedEntry(
  locatedByPlace: Map<string, TimePersonEntry[]>,
  placeId: string,
  entry: TimePersonEntry
): void {
  let arr = locatedByPlace.get(placeId);
  if (!arr) {
    arr = [entry];
    locatedByPlace.set(placeId, arr);
  } else {
    arr.push(entry);
  }
}

export function computeTimeSnapshot(
  bundle: ArchiveBundle,
  year: number,
  placesById: ReadonlyMap<string, Place>,
  referenceYear = getCurrentReferenceYear()
): TimeSnapshot {
  const index = getOrBuildTimeIndex(bundle);
  const locatedByPlace = new Map<string, TimePersonEntry[]>();
  const unlocatedPeople: TimePersonEntry[] = [];

  for (const item of index.indexedPeople) {
    const { person, nameLower, events: pEvents, spans: pSpans, minEventYear, maxEventYear } = item;
    if (!isPersonAliveFromBounds(person, year, minEventYear, maxEventYear, referenceYear)) {
      continue;
    }

    const age = person.birth_year === null ? null : Math.max(0, year - person.birth_year);

    let firstSameYearEvent: ArchiveEvent | undefined;
    let sameYearPlace: Place | undefined;
    let sameYearWithPlace: ArchiveEvent | undefined;
    for (const ev of pEvents) {
      if (ev.year === year) {
        if (!firstSameYearEvent) {
          firstSameYearEvent = ev;
        }
        const candPlace = ev.place_id ? placesById.get(ev.place_id) : undefined;
        if (candPlace) {
          sameYearWithPlace = ev;
          sameYearPlace = resolveKnownCanonicalPlace(candPlace, placesById);
          break;
        }
      }
    }

    if (sameYearWithPlace && sameYearPlace) {
      const act = summarizeActivity(sameYearWithPlace, person.full_name, nameLower, sameYearPlace.name);
      pushLocatedEntry(locatedByPlace, sameYearPlace.id, {
        person,
        age,
        place: sameYearPlace,
        tier: 'Confirmed',
        activityTitle: act.title,
        activityNote: act.note,
        nearestEventId: sameYearWithPlace.id,
        exactYearMatch: true,
      });
      continue;
    }

    let bestSpan: ResidenceSpan | undefined;
    let bestSpanPlace: Place | undefined;
    for (const s of pSpans) {
      if (s.startYear <= year && year <= s.endYear) {
        const candPlace = placesById.get(s.span.place_id);
        if (candPlace) {
          bestSpan = s.span;
          bestSpanPlace = resolveKnownCanonicalPlace(candPlace, placesById);
          break;
        }
      }
    }

    if (bestSpan && bestSpanPlace) {
      let closestEv: ArchiveEvent | null = null;
      let closestGap = Infinity;
      for (const ev of pEvents) {
        if (ev.year !== null) {
          const g = Math.abs(ev.year - year);
          if (g < closestGap) {
            closestGap = g;
            closestEv = ev;
          }
        }
      }

      const spanYearsText = `${bestSpan.start_year}–${bestSpan.end_year}`;
      let activityTitle: string;
      let activityNote: string;
      if (firstSameYearEvent) {
        const act = summarizeActivity(firstSameYearEvent, person.full_name, nameLower, bestSpanPlace.name);
        activityTitle = act.title;
        activityNote = act.note;
      } else {
        activityTitle = `Residing in ${bestSpanPlace.name}`;
        activityNote =
          closestEv && closestGap <= 3
            ? `${summarizeActivity(closestEv, person.full_name, nameLower, bestSpanPlace.name).title} (${closestEv.display_date}); residing here ${spanYearsText}.`
            : `Documented in ${bestSpanPlace.name} across ${spanYearsText}.`;
      }

      pushLocatedEntry(locatedByPlace, bestSpanPlace.id, {
        person,
        age,
        place: bestSpanPlace,
        tier: bestSpan.confidence_tier,
        activityTitle,
        activityNote,
        nearestEventId: firstSameYearEvent?.id || closestEv?.id || bestSpan.from_event_id,
        exactYearMatch: Boolean(firstSameYearEvent),
      });
      continue;
    }

    const bestEv = findBestNearbyPlacedEvent(pEvents, year, placesById);
    const bestEvRawPlace = bestEv?.place_id ? placesById.get(bestEv.place_id) : undefined;
    if (bestEv && bestEvRawPlace && bestEv.year !== null) {
      const place = resolveKnownCanonicalPlace(bestEvRawPlace, placesById);
      const rawDiff = Math.abs(bestEv.year - year);
      const tier: ConfidenceTier = rawDiff <= MAX_INFERRED_GAP_YEARS ? 'Inferred' : 'Possible';
      const direction = bestEv.year <= year ? 'Last recorded' : 'Recorded';
      let activityTitle: string;
      let activityNote: string;
      if (firstSameYearEvent) {
        const act = summarizeActivity(firstSameYearEvent, person.full_name, nameLower, place.name);
        activityTitle = act.title;
        activityNote = act.note;
      } else {
        const cleanedBest = summarizeActivity(bestEv, person.full_name, nameLower, place.name);
        activityTitle = `Likely in ${place.name}`;
        activityNote = `${direction} in ${bestEv.year}: ${cleanedBest.title}.`;
      }

      pushLocatedEntry(locatedByPlace, place.id, {
        person,
        age,
        place,
        tier,
        activityTitle,
        activityNote,
        nearestEventId: firstSameYearEvent?.id || bestEv.id,
        exactYearMatch: Boolean(firstSameYearEvent),
      });
      continue;
    }

    const fallbackEvent = firstSameYearEvent || pEvents[0] || null;
    let activityTitle = 'Location unrecorded';
    let activityNote = `No specific town archived near ${year}.`;
    if (firstSameYearEvent) {
      const act = summarizeActivity(firstSameYearEvent, person.full_name, nameLower);
      activityTitle = act.title;
      activityNote = act.note;
    } else if (person.birth_year && person.death_year) {
      activityNote = `Lived ${person.birth_year}–${person.death_year}; no address archived near ${year}.`;
    }

    unlocatedPeople.push({
      person,
      age,
      place: null,
      tier: 'Unlocated',
      activityTitle,
      activityNote,
      nearestEventId: fallbackEvent?.id || null,
      exactYearMatch: Boolean(firstSameYearEvent),
    });
  }

  const localEventsNearYear: IndexedLocalEvent[] = [];
  for (const item of index.localAndStateEvents) {
    if (Math.abs(item.year - year) <= 1) {
      localEventsNearYear.push(item);
    }
  }

  const isCountryPlace = (placeId: string): boolean => placesById.get(placeId)?.place_type === 'country';

  const lanes: TimePlaceLane[] = [];
  for (const [placeId, people] of locatedByPlace.entries()) {
    const place = placesById.get(placeId);
    if (!place) {
      continue;
    }

    people.sort((a, b) => {
      if (a.exactYearMatch !== b.exactYearMatch) {
        return a.exactYearMatch ? -1 : 1;
      }
      const td = ENTRY_TIER_ORDER[a.tier] - ENTRY_TIER_ORDER[b.tier];
      if (td !== 0) {
        return td;
      }
      return (
        (b.age ?? -1) - (a.age ?? -1) || DEFAULT_COLLATOR.compare(a.person.full_name, b.person.full_name)
      );
    });

    let matchingLocal: ArchiveEvent[] = [];
    if (localEventsNearYear.length > 0) {
      const ancSet = getPlaceAncestorSet(index, place.id);
      for (const loc of localEventsNearYear) {
        const evPid = loc.placeId;
        let matched = false;
        if (evPid === place.id || ancSet.has(evPid)) {
          matched = !isCountryPlace(evPid);
        } else {
          const locAncestors =
            loc.event.place_ancestors ?? (loc.placeId ? index.ancestorsRef[loc.placeId] : undefined) ?? [];
          for (const ancId of locAncestors) {
            if (ancSet.has(ancId) && !isCountryPlace(ancId)) {
              matched = true;
              break;
            }
          }
        }
        if (matched) {
          matchingLocal.push(loc.event);
        }
      }
      if (matchingLocal.length > 1) {
        matchingLocal.sort((a, b) => Math.abs((a.year ?? year) - year) - Math.abs((b.year ?? year) - year));
      }
      if (matchingLocal.length > 3) {
        matchingLocal = matchingLocal.slice(0, 3);
      }
    }

    lanes.push({ place, people, localEvents: matchingLocal });
  }

  lanes.sort(compareTimeLanes);

  unlocatedPeople.sort(
    (a, b) =>
      (b.age ?? -1) - (a.age ?? -1) || DEFAULT_COLLATOR.compare(a.person.full_name, b.person.full_name)
  );

  let macroEvents: ArchiveEvent[] = [];
  for (const m of index.macroEvents) {
    const matches = m.isContextSpan
      ? year >= m.spanStartYear && year <= m.spanEndYear
      : Math.abs(m.year - year) <= 1;
    if (matches) {
      macroEvents.push(m.event);
    }
  }
  if (macroEvents.length > 1) {
    macroEvents.sort((a, b) => {
      const aExact = a.year === year ? 0 : 1;
      const bExact = b.year === year ? 0 : 1;
      if (aExact !== bExact) {
        return aExact - bExact;
      }
      return (a.severity_rank ?? 5) - (b.severity_rank ?? 5);
    });
  }
  if (macroEvents.length > 4) {
    macroEvents = macroEvents.slice(0, 4);
  }

  let locatedCount = 0;
  for (const lane of lanes) {
    locatedCount += lane.people.length;
  }

  return {
    year,
    totalAlive: locatedCount + unlocatedPeople.length,
    locatedCount,
    unlocatedCount: unlocatedPeople.length,
    lanes,
    unlocatedPeople,
    macroEvents,
  };
}

function countTimeSnapshotFast(
  index: CompiledTimeIndex,
  year: number,
  placesById: ReadonlyMap<string, Place>,
  referenceYear: number
): { totalAlive: number; locatedCount: number } {
  let locatedCount = 0;
  let unlocatedCount = 0;

  for (const item of index.indexedPeople) {
    const { person, events: pEvents, spans: pSpans, minEventYear, maxEventYear } = item;
    if (!isPersonAliveFromBounds(person, year, minEventYear, maxEventYear, referenceYear)) {
      continue;
    }

    let resolvedPlace: Place | null = null;
    for (const ev of pEvents) {
      if (ev.year === year && ev.place_id) {
        const cand = placesById.get(ev.place_id);
        if (cand) {
          resolvedPlace = resolveKnownCanonicalPlace(cand, placesById);
          break;
        }
      }
    }

    if (!resolvedPlace) {
      for (const s of pSpans) {
        if (s.startYear <= year && year <= s.endYear) {
          const cand = placesById.get(s.span.place_id);
          if (cand) {
            resolvedPlace = resolveKnownCanonicalPlace(cand, placesById);
            break;
          }
        }
      }
    }

    if (!resolvedPlace) {
      const bestEv = findBestNearbyPlacedEvent(pEvents, year, placesById);
      const cand = bestEv?.place_id ? placesById.get(bestEv.place_id) : undefined;
      if (cand) {
        resolvedPlace = resolveKnownCanonicalPlace(cand, placesById);
      }
    }

    if (resolvedPlace && placesById.has(resolvedPlace.id)) {
      locatedCount += 1;
    } else {
      unlocatedCount += 1;
    }
  }

  return {
    totalAlive: locatedCount + unlocatedCount,
    locatedCount,
  };
}

export function getSuggestedSnapshotYears(
  bundle: ArchiveBundle,
  placesById: ReadonlyMap<string, Place>,
  anchorYears?: readonly AnchorYearConfig[]
): SuggestedYearMarker[] {
  const anchors = anchorYears && anchorYears.length > 0 ? anchorYears : DEFAULT_ANCHOR_YEARS;
  const index = getOrBuildTimeIndex(bundle);

  let byAnchors = index.suggestedByPlaces.get(placesById);
  if (byAnchors) {
    const cached = byAnchors.get(anchors);
    if (cached) {
      return cached.map((m) => ({ ...m }));
    }
  } else {
    byAnchors = new Map();
    index.suggestedByPlaces.set(placesById, byAnchors);
  }

  const referenceYear = getCurrentReferenceYear();
  const markers: SuggestedYearMarker[] = [];
  for (const item of anchors) {
    const counts = countTimeSnapshotFast(index, item.year, placesById, referenceYear);
    if (counts.totalAlive > 0) {
      markers.push({
        year: item.year,
        label: item.label,
        aliveCount: counts.totalAlive,
        locatedCount: counts.locatedCount,
      });
    }
  }

  byAnchors.set(anchors, markers);
  return markers.map((m) => ({ ...m }));
}

export function pickDefaultSnapshotYear(
  bundle: ArchiveBundle,
  placesById: ReadonlyMap<string, Place>,
  anchorYears?: readonly AnchorYearConfig[]
): number {
  const markers = getSuggestedSnapshotYears(bundle, placesById, anchorYears);
  const modern = markers.filter((m) => m.year >= 1880 && m.year <= 1945);
  const pool = modern.length > 0 ? modern : markers;
  const firstMarker = pool[0];
  if (!firstMarker) {
    return 1900;
  }
  let best = firstMarker;
  for (const m of pool) {
    if (m.locatedCount > best.locatedCount) {
      best = m;
    }
  }
  return best.year;
}
