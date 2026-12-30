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

  for (let i = 0; i < numPeople; i += 1) {
    const p = compiledPeople[i];
    if (p) {
      peopleById.set(p.id, p);
      personIdxById.set(p.id, i);
    }
  }

  let referencedMediaEventIds: Set<string> | null = null;
  if (!compiledMediaOverlay && media && media.length > 0) {
    for (let i = 0; i < media.length; i += 1) {
      const evId = media[i]?.event_id;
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
  if (sharedResidenceSpans) {
    residenceSpans = new Array<ResidenceSpan>(sharedResidenceSpans.length);
    for (let i = 0; i < sharedResidenceSpans.length; i += 1) {
      const span = sharedResidenceSpans[i];
      if (span) {
        residenceSpans[i] = { ...span };
      }
    }
  } else {
    const pairCache = getProximityPairCache(placesById, rawPlaces);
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
    if (onComputedPrivateSpans) {
      onComputedPrivateSpans(residenceSpans, !includeLivingSpans && !hasMixedDeceasedLivingAnchor);
    }
  }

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

  return {
    compiledPeople,
    peopleById,
    eventsById,
    residenceSpans,
  };
}
