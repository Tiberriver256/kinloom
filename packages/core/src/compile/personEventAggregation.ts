import { edtfYear } from '../edtf.js';
import {
  appendResidenceSpansForPerson,
  getProximityPairCache,
  type ResidenceAnchor,
} from '../residenceSpans.js';
import type {
  ArchiveEvent,
  MediaItem,
  Person,
  Place,
  RawPerson,
  ResidenceSpan,
} from '../schemas/entities.js';
import type { CompiledMediaOverlay } from './types.js';

export interface AggregatePersonEventsInput {
  readonly redactedRawPeople: RawPerson[];
  readonly sortedEvents: readonly ArchiveEvent[];
  readonly placesById: ReadonlyMap<string, Place>;
  readonly rawPlaces: readonly Place[];
  readonly livingIds: ReadonlySet<string>;
  readonly includeLivingSpans: boolean;
  readonly compiledMediaOverlay?: CompiledMediaOverlay | null | undefined;
  readonly media?: readonly MediaItem[] | undefined;
  readonly sharedResidenceSpans?: readonly ResidenceSpan[] | undefined;
  readonly onComputedPrivateSpans?:
    | ((spans: readonly ResidenceSpan[], canShareWithPublic: boolean) => void)
    | undefined;
  readonly preBirthYears: readonly (number | null)[] | null;
  readonly preDeathYears: readonly (number | null)[] | null;
}

export interface AggregatePersonEventsResult {
  readonly compiledPeople: Person[];
  readonly peopleById: Map<string, Person>;
  readonly eventsById: Map<string, ArchiveEvent>;
  readonly residenceSpans: ResidenceSpan[];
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
    const a = extraPlaces[0] as string;
    const b = extraPlaces[1] as string;
    const c = extraPlaces[2] as string;
    return b === c && a !== b ? b : a;
  }
  if (len === 4) {
    const a = extraPlaces[0] as string;
    const b = extraPlaces[1] as string;
    const c = extraPlaces[2] as string;
    const d = extraPlaces[3] as string;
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
  for (const pid of extraPlaces) {
    const nextCount = (placeCounts.get(pid) ?? 0) + 1;
    placeCounts.set(pid, nextCount);
    if (nextCount > bestCount) {
      bestCount = nextCount;
      primaryPlaceId = pid;
    }
  }
  return primaryPlaceId;
}

export function aggregatePersonEventsAndSpans(
  params: AggregatePersonEventsInput
): AggregatePersonEventsResult {
  const {
    redactedRawPeople,
    sortedEvents,
    placesById,
    rawPlaces,
    livingIds,
    includeLivingSpans,
    compiledMediaOverlay,
    media,
    sharedResidenceSpans,
    onComputedPrivateSpans,
    preBirthYears,
    preDeathYears,
  } = params;

  const numPeople = redactedRawPeople.length;
  const compiledPeople = redactedRawPeople as Person[];
  const peopleById = new Map<string, Person>();
  const personIdxById = new Map<string, number>();

  let personIndex = 0;
  for (const p of compiledPeople) {
    peopleById.set(p.id, p);
    personIdxById.set(p.id, personIndex);
    personIndex += 1;
  }

  let referencedMediaEventIds: Set<string> | null = null;
  if (!compiledMediaOverlay && media && media.length > 0) {
    for (const item of media) {
      const evId = item.event_id;
      if (evId) {
        if (!referencedMediaEventIds) {
          referencedMediaEventIds = new Set<string>();
        }
        referencedMediaEventIds.add(evId);
      }
    }
  }

  const reuseSharedSpans = Boolean(sharedResidenceSpans);
  const eventsById = new Map<string, ArchiveEvent>();
  const buildFullEventsById = Boolean(compiledMediaOverlay);
  const eventCounts = new Int32Array(numPeople);
  const firstPlaceByPerson = new Array<string | undefined>(numPeople);
  const secondPlaceByPerson = new Array<string | undefined>(numPeople);
  const extraPlacesByPerson = new Array<string[] | undefined>(numPeople);
  const anchorsByPersonIdx = reuseSharedSpans ? null : new Array<ResidenceAnchor[] | undefined>(numPeople);
  let hasMixedDeceasedLivingAnchor = false;
  const hasLivingSet = livingIds.size > 0;

  for (const ev of sortedEvents) {
    if (buildFullEventsById || referencedMediaEventIds?.has(ev.id)) {
      eventsById.set(ev.id, ev);
    }
    const pts = ev.participants;
    const ptLen = pts.length;
    if (ptLen === 0) {
      continue;
    }
    const pt0 = pts[0] as (typeof pts)[number];
    const evPlaceId = ev.place_id;
    const isAnchor =
      !reuseSharedSpans &&
      ev.event_kind === 'residence_anchor' &&
      ev.time_min !== null &&
      ev.time_max !== null &&
      Boolean(evPlaceId);

    const recordPersonEvent = (pIdx: number): void => {
      eventCounts[pIdx] = (eventCounts[pIdx] as number) + 1;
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
        const person = compiledPeople[pIdx] as Person;
        if (!person.is_living || includeLivingSpans) {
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

    if (ptLen === 1) {
      const idx0 = personIdxById.get(pt0.person_id);
      if (idx0 !== undefined) {
        recordPersonEvent(idx0);
      }
      continue;
    }

    if (isAnchor && !hasMixedDeceasedLivingAnchor && hasLivingSet) {
      let sawDeceased = false;
      let sawLiving = false;
      for (const pt of pts) {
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

    if (ptLen === 2) {
      const pt1 = pts[1] as (typeof pts)[number];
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
    for (const pt of pts) {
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
  if (sharedResidenceSpans) {
    residenceSpans = new Array<ResidenceSpan>(sharedResidenceSpans.length);
    let spanIdx = 0;
    for (const span of sharedResidenceSpans) {
      residenceSpans[spanIdx] = { ...span };
      spanIdx += 1;
    }
  } else {
    const pairCache = getProximityPairCache(placesById, rawPlaces);
    residenceSpans = [];
    const anchorLists = anchorsByPersonIdx as (ResidenceAnchor[] | undefined)[];
    let idx = 0;
    for (const person of compiledPeople) {
      const anchors = anchorLists[idx];
      if (anchors && anchors.length > 0) {
        appendResidenceSpansForPerson(
          person.id,
          anchors,
          placesById,
          pairCache,
          residenceSpans,
          residenceSpans.length
        );
      }
      idx += 1;
    }
    if (onComputedPrivateSpans) {
      onComputedPrivateSpans(residenceSpans, !includeLivingSpans && !hasMixedDeceasedLivingAnchor);
    }
  }

  const placeCounts = new Map<string, number>();

  let pSummaryIdx = 0;
  for (const p of compiledPeople) {
    p.birth_year =
      preBirthYears && !p.is_living ? (preBirthYears[pSummaryIdx] as number | null) : edtfYear(p.birth_edtf);
    p.death_year =
      preDeathYears && !p.is_living ? (preDeathYears[pSummaryIdx] as number | null) : edtfYear(p.death_edtf);
    p.event_count = eventCounts[pSummaryIdx] as number;
    p.media_count = 0;
    p.primary_place_id = resolvePrimaryPlaceId(
      firstPlaceByPerson[pSummaryIdx],
      extraPlacesByPerson[pSummaryIdx],
      placeCounts
    );
    pSummaryIdx += 1;
  }

  return {
    compiledPeople,
    peopleById,
    eventsById,
    residenceSpans,
  };
}
