import { haversineMiles } from '../edtf.js';
import { fastLocaleCompare } from '../fastCompare.js';
import type { ArchiveBundle, ArchiveEvent, Person, Place } from '../schemas/entities.js';

/** Default geographic jump threshold in kilometers for {@link detectMigrationGaps}. */
export const DEFAULT_MIGRATION_GAP_MIN_KM = 50;

const KM_PER_STATUTE_MILE = 1.609344;
const EARTH_RADIUS_KM = 3958.7613 * KM_PER_STATUTE_MILE;
const DEG_TO_RAD = Math.PI / 180;

const MILITARY_OR_WARTIME_RE =
  /\b(?:a(?:ir force|rmy)|b(?:a(?:rracks|tt(?:alion|le of)))|c(?:ivil war|ombat)|d(?:eploy(?:ed|ment)|raft(?:ed)?)|enlist(?:ed|ment)|garrison|infantry|korean war|m(?:arines|ilitary)|nav(?:al|y)|regiment|s(?:oldier|tationed)|tour of duty|vietnam war|w(?:ar(?: service|time)|orld war|wi{1,2}))\b/i;

const RECORDED_MIGRATION_RE =
  /\b(?:arriv(?:al|ed)|emigrat|homestead|immigrat|m(?:igrat|oved)|naturaliz|passenger list|relocat|s(?:ettled|hip manifest))/i;

const RE_BIRTH_TITLE = /\b(?:birth|born)\b/i;
const RE_MARRIAGE_TITLE = /\b(?:marr|wedding)\b/i;
const RE_DEATH_TITLE = /\b(?:death|died)\b/i;
const RE_BURIAL_TITLE = /\b(?:burial|buried)\b/i;
const RE_CENSUS_TITLE = /\bcensus\b/i;
const RE_RESIDENCE_TITLE = /\b(?:resid|lived|home)\b/i;

const MILITARY_CATEGORIES = new Set(['military', 'wartime', 'war_service', 'deployment']);
const MIGRATION_CATEGORIES = new Set([
  'migration',
  'immigration',
  'emigration',
  'relocation',
  'move',
  'naturalization',
]);
const PARENT_PARTICIPANT_ROLES = new Set(['father', 'mother', 'parent']);

export type MigrationGapKind = 'intra_life' | 'generational';

export interface MigrationGapAnchor {
  readonly year: number | null;
  readonly label: string;
  readonly eventId: string | null;
  readonly place: Place;
}

export interface MigrationGap {
  readonly id: string;
  readonly kind: MigrationGapKind;
  readonly personId: string;
  readonly personName: string;
  readonly relatedPersonId: string | null;
  readonly relatedPersonName: string | null;
  readonly fromPlace: Place;
  readonly toPlace: Place;
  readonly distanceKm: number;
  readonly fromYear: number | null;
  readonly toYear: number | null;
  readonly fromAnchor: MigrationGapAnchor;
  readonly toAnchor: MigrationGapAnchor;
  readonly windowLabel: string;
  readonly epistemicStatus: 'inferred';
}

export interface DetectMigrationGapsOptions {
  readonly minDistanceKm?: number | undefined;
  readonly personId?: string | undefined;
  readonly includeIntraLife?: boolean | undefined;
  readonly includeGenerational?: boolean | undefined;
}

interface PersonDatedAnchor {
  readonly event: ArchiveEvent;
  readonly place: Place;
  readonly placeIdx: number;
  readonly year: number | null;
  readonly sortKey: number;
  readonly isMigration: boolean;
  readonly isDated: boolean;
}

/**
 * Calculates great-circle distance in kilometers between two WGS84 coordinates.
 */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  return haversineMiles(lat1, lng1, lat2, lng2) * KM_PER_STATUTE_MILE;
}

function isLivingPerson(person: Pick<Person, 'is_living' | 'full_name'>): boolean {
  if (person.is_living) {
    return true;
  }
  const name = person.full_name;
  return name === 'Living' || (name.length >= 6 && name.trim() === 'Living');
}

function isGeocodedPlace(place: Place | undefined): place is Place {
  return place !== undefined && Number.isFinite(place.lat) && Number.isFinite(place.lng);
}

/**
 * Identifies brief military or wartime posting events that should not trigger false migration gaps.
 */
export function isMilitaryOrWartimePostingEvent(
  event: Pick<ArchiveEvent, 'category' | 'title' | 'summary'>
): boolean {
  const rawCat = event.category;
  if (rawCat) {
    const category = rawCat.trim().toLowerCase();
    if (category === 'birth') {
      return false;
    }
    if (MILITARY_CATEGORIES.has(category)) {
      return true;
    }
  }
  return MILITARY_OR_WARTIME_RE.test(event.title) || MILITARY_OR_WARTIME_RE.test(event.summary);
}

function isRecordedMigrationEvent(event: Pick<ArchiveEvent, 'category' | 'title'>): boolean {
  const rawCat = event.category;
  if (rawCat) {
    const category = rawCat.trim().toLowerCase();
    if (MIGRATION_CATEGORIES.has(category)) {
      return true;
    }
  }
  return RECORDED_MIGRATION_RE.test(event.title);
}

function resolveAnchorLabel(event: Pick<ArchiveEvent, 'category' | 'event_kind' | 'title'>): string {
  const rawCat = event.category;
  if (rawCat) {
    const category = rawCat.trim().toLowerCase();
    if (category === 'birth') return 'birth';
    if (category === 'marriage') return 'marriage';
    if (category === 'death') return 'death';
    if (category === 'burial') return 'burial';
    if (category === 'census') return 'census';
    if (category === 'residence') return 'residence';
  }
  if (event.event_kind === 'residence_anchor') return 'residence';
  const title = event.title;
  if (RE_BIRTH_TITLE.test(title)) return 'birth';
  if (RE_MARRIAGE_TITLE.test(title)) return 'marriage';
  if (RE_DEATH_TITLE.test(title)) return 'death';
  if (RE_BURIAL_TITLE.test(title)) return 'burial';
  if (RE_CENSUS_TITLE.test(title)) return 'census';
  if (RE_RESIDENCE_TITLE.test(title)) return 'residence';
  return 'record';
}

function formatMigrationWindowLabel(
  fromYear: number | null,
  fromLabel: string,
  toYear: number | null,
  toLabel: string
): string {
  if (fromYear !== null && toYear !== null) {
    if (fromYear === toYear) {
      return `in ${fromYear} (${fromLabel} to ${toLabel})`;
    }
    return `between ${fromYear} (${fromLabel}) and ${toYear} (${toLabel})`;
  }
  if (fromYear !== null) {
    return `after ${fromYear} (${fromLabel})`;
  }
  if (toYear !== null) {
    return `before ${toYear} (${toLabel})`;
  }
  return `undated (${fromLabel} to ${toLabel})`;
}

function computeEventSortKey(event: ArchiveEvent): number {
  if (event.time_min !== null) {
    return event.time_min;
  }
  return (event.year ?? 0) * 365;
}

function isBirthEventForChild(event: ArchiveEvent, childId: string): boolean {
  const rawCat = event.category;
  let looksLikeBirth = false;
  if (typeof rawCat === 'string' && rawCat.length > 0) {
    const category = rawCat.trim().toLowerCase();
    if (category === 'birth') {
      looksLikeBirth = true;
    } else if (
      category === 'marriage' ||
      category === 'death' ||
      category === 'burial' ||
      category === 'census' ||
      category === 'residence'
    ) {
      return false;
    }
  }
  if (!looksLikeBirth) {
    if (event.event_kind === 'residence_anchor' || !RE_BIRTH_TITLE.test(event.title)) {
      return false;
    }
  }
  for (let i = 0; i < event.participants.length; i += 1) {
    const pt = event.participants[i];
    if (pt && pt.person_id === childId && !PARENT_PARTICIPANT_ROLES.has(pt.role.trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}

function sortAnchors(list: PersonDatedAnchor[]): void {
  const len = list.length;
  if (len <= 1) {
    return;
  }
  if (len <= 16) {
    for (let i = 1; i < len; i += 1) {
      const curr = list[i] as PersonDatedAnchor;
      let j = i - 1;
      while (j >= 0) {
        const prev = list[j] as PersonDatedAnchor;
        if (
          prev.sortKey < curr.sortKey ||
          (prev.sortKey === curr.sortKey && prev.event.id <= curr.event.id)
        ) {
          break;
        }
        list[j + 1] = prev;
        j -= 1;
      }
      list[j + 1] = curr;
    }
    return;
  }
  list.sort((a, b) => a.sortKey - b.sortKey || fastLocaleCompare(a.event.id, b.event.id));
}

/**
 * Detects unexplained geographic jumps (`> minDistanceKm`, default 50 km) across intra-life
 * dated events and parent-to-child birthplaces, returning bounded `inferred` migration windows.
 *
 * @remarks
 * Privacy invariant: skips living people (`is_living: true` or redacted `'Living'`) fail-closed
 * for both intra-life and parent/child generational analysis.
 */
export function detectMigrationGaps(
  bundle: ArchiveBundle,
  options?: DetectMigrationGapsOptions
): MigrationGap[] {
  const minDistanceKm = options?.minDistanceKm ?? DEFAULT_MIGRATION_GAP_MIN_KM;
  const personIdFilter = options?.personId;
  const includeIntraLife = options?.includeIntraLife ?? true;
  const includeGenerational = options?.includeGenerational ?? true;

  const peopleById = new Map<string, Person>();
  const eligiblePeople = new Set<string>();
  for (let i = 0; i < bundle.people.length; i += 1) {
    const person = bundle.people[i];
    if (!person) {
      continue;
    }
    peopleById.set(person.id, person);
    if (!isLivingPerson(person)) {
      eligiblePeople.add(person.id);
    }
  }

  // Dense integer place indexing + precomputed unit-sphere (px, py, pz) coordinates
  // so distance threshold checks use 1 dot product (3 muls + 2 adds) instead of 7 trig calls!
  const placeCount = bundle.places.length;
  const placeIdxById = new Map<string, number>();
  const geocodedPlaces: (Place | undefined)[] = new Array(placeCount);
  const px = new Float64Array(placeCount);
  const py = new Float64Array(placeCount);
  const pz = new Float64Array(placeCount);
  for (let i = 0; i < placeCount; i += 1) {
    const place = bundle.places[i];
    if (!place) {
      continue;
    }
    placeIdxById.set(place.id, i);
    if (isGeocodedPlace(place)) {
      geocodedPlaces[i] = place;
      const latRad = place.lat * DEG_TO_RAD;
      const lngRad = place.lng * DEG_TO_RAD;
      const cosLat = Math.cos(latRad);
      px[i] = cosLat * Math.cos(lngRad);
      py[i] = cosLat * Math.sin(lngRad);
      pz[i] = Math.sin(latRad);
    }
  }

  // Precompute dense ancestor Sets keyed by integer place index for O(1) hierarchy checks
  const ancestorIdxSets: (Set<number> | null)[] = new Array(placeCount).fill(null);
  const placeAncestors = bundle.place_ancestors;
  for (let i = 0; i < placeCount; i += 1) {
    const place = bundle.places[i];
    if (!place) {
      continue;
    }
    const ancIds = placeAncestors[place.id];
    if (ancIds && ancIds.length > 0) {
      const set = new Set<number>();
      for (let j = 0; j < ancIds.length; j += 1) {
        const aid = ancIds[j];
        if (aid !== undefined) {
          const aIdx = placeIdxById.get(aid);
          if (aIdx !== undefined) {
            set.add(aIdx);
          }
        }
      }
      if (set.size > 0) {
        ancestorIdxSets[i] = set;
      }
    }
  }

  const isSameHierarchyIdx = (idxA: number, idxB: number): boolean => {
    if (idxA === idxB) {
      return true;
    }
    const setA = ancestorIdxSets[idxA];
    if (setA !== null && setA !== undefined && setA.has(idxB)) {
      return true;
    }
    const setB = ancestorIdxSets[idxB];
    return setB !== null && setB !== undefined && setB.has(idxA);
  };

  // Conservative cosine margin (1e-5 rad ~ 60 meters) ensures dot-product reject is exact
  // and falls back to exact haversineKm near the boundary.
  const thresholdAngle = minDistanceKm / EARTH_RADIUS_KM;
  const definitelyWithinCos = Math.cos(Math.max(0, thresholdAngle - 1e-5));
  const definitelyBeyondCos = Math.cos(thresholdAngle + 1e-5);

  const isWithinOrEqualKm = (idxA: number, idxB: number, placeA: Place, placeB: Place): boolean => {
    if (idxA === idxB) {
      return true;
    }
    const dot =
      (px[idxA] ?? 0) * (px[idxB] ?? 0) +
      (py[idxA] ?? 0) * (py[idxB] ?? 0) +
      (pz[idxA] ?? 0) * (pz[idxB] ?? 0);
    if (dot >= definitelyWithinCos) {
      return true;
    }
    if (dot <= definitelyBeyondCos) {
      return false;
    }
    return haversineKm(placeA.lat, placeA.lng, placeB.lat, placeB.lng) <= minDistanceKm;
  };

  const anchorsByPerson = new Map<string, PersonDatedAnchor[]>();
  const migrationYearsByPerson = new Map<string, number[]>();
  const migrationSortKeysByPerson = new Map<string, number[]>();

  const events = bundle.events;
  for (let ei = 0; ei < events.length; ei += 1) {
    const ev = events[ei];
    if (!ev || (ev.scope !== 'personal' && ev.scope !== 'family')) {
      continue;
    }
    const pts = ev.participants;
    const ptsLen = pts.length;
    if (ptsLen === 0) {
      continue;
    }
    // Skip events with no eligible (non-living) participants before running any regexes
    let hasEligible = false;
    if (ptsLen === 1) {
      const p0 = pts[0];
      hasEligible = p0 !== undefined && eligiblePeople.has(p0.person_id);
    } else {
      for (let pi = 0; pi < ptsLen; pi += 1) {
        const pt = pts[pi];
        if (pt && eligiblePeople.has(pt.person_id)) {
          hasEligible = true;
          break;
        }
      }
    }
    if (!hasEligible) {
      continue;
    }

    const pIdx = ev.place_id ? placeIdxById.get(ev.place_id) : undefined;
    const place = pIdx !== undefined ? geocodedPlaces[pIdx] : undefined;
    const hasChronology = ev.year !== null || ev.time_min !== null;

    if (!place) {
      // Unplaced events only matter if they are dated recorded migrations
      if (!hasChronology || !isRecordedMigrationEvent(ev) || isMilitaryOrWartimePostingEvent(ev)) {
        continue;
      }
      const sortKey = computeEventSortKey(ev);
      for (let pi = 0; pi < ptsLen; pi += 1) {
        const pt = pts[pi];
        if (!pt || !eligiblePeople.has(pt.person_id)) {
          continue;
        }
        let keys = migrationSortKeysByPerson.get(pt.person_id);
        if (!keys) {
          keys = [];
          migrationSortKeysByPerson.set(pt.person_id, keys);
        }
        keys.push(sortKey);
        if (ev.year !== null) {
          let years = migrationYearsByPerson.get(pt.person_id);
          if (!years) {
            years = [];
            migrationYearsByPerson.set(pt.person_id, years);
          }
          years.push(ev.year);
        }
      }
      continue;
    }

    if (isMilitaryOrWartimePostingEvent(ev)) {
      continue;
    }
    const isMigration = isRecordedMigrationEvent(ev);
    const sortKey = computeEventSortKey(ev);

    if (isMigration && hasChronology) {
      for (let pi = 0; pi < ptsLen; pi += 1) {
        const pt = pts[pi];
        if (!pt || !eligiblePeople.has(pt.person_id)) {
          continue;
        }
        let keys = migrationSortKeysByPerson.get(pt.person_id);
        if (!keys) {
          keys = [];
          migrationSortKeysByPerson.set(pt.person_id, keys);
        }
        keys.push(sortKey);
        if (ev.year !== null) {
          let years = migrationYearsByPerson.get(pt.person_id);
          if (!years) {
            years = [];
            migrationYearsByPerson.set(pt.person_id, years);
          }
          years.push(ev.year);
        }
      }
    }

    for (let pi = 0; pi < ptsLen; pi += 1) {
      const pt = pts[pi];
      if (!pt || !eligiblePeople.has(pt.person_id)) {
        continue;
      }
      if (!hasChronology && !isBirthEventForChild(ev, pt.person_id)) {
        continue;
      }
      let list = anchorsByPerson.get(pt.person_id);
      if (!list) {
        list = [];
        anchorsByPerson.set(pt.person_id, list);
      }
      list.push({
        event: ev,
        place,
        placeIdx: pIdx as number,
        year: ev.year,
        sortKey,
        isMigration,
        isDated: hasChronology,
      });
    }
  }

  for (const list of anchorsByPerson.values()) {
    sortAnchors(list);
  }

  const gaps: MigrationGap[] = [];
  const emittedPairsByPerson = new Set<string>();

  if (includeIntraLife) {
    for (const [personId, anchors] of anchorsByPerson) {
      if (personIdFilter && personId !== personIdFilter) {
        continue;
      }
      const person = peopleById.get(personId);
      if (!person) {
        continue;
      }
      const migrationKeys = migrationSortKeysByPerson.get(personId);

      let prev: PersonDatedAnchor | undefined;
      for (let ai = 0; ai < anchors.length; ai += 1) {
        const curr = anchors[ai];
        if (!curr || !curr.isDated) {
          continue;
        }
        if (!prev) {
          prev = curr;
          continue;
        }
        if (curr.isMigration) {
          prev = curr;
          continue;
        }
        if (migrationKeys && migrationKeys.length > 0) {
          const prevSortKey = prev.sortKey;
          let bridged = false;
          for (let mi = 0; mi < migrationKeys.length; mi += 1) {
            const k = migrationKeys[mi] ?? 0;
            if (k > prevSortKey && k <= curr.sortKey) {
              bridged = true;
              break;
            }
          }
          if (bridged) {
            prev = curr;
            continue;
          }
        }
        if (isSameHierarchyIdx(prev.placeIdx, curr.placeIdx)) {
          prev = curr;
          continue;
        }
        if (isWithinOrEqualKm(prev.placeIdx, curr.placeIdx, prev.place, curr.place)) {
          prev = curr;
          continue;
        }
        const rawDist = haversineKm(prev.place.lat, prev.place.lng, curr.place.lat, curr.place.lng);
        if (rawDist > minDistanceKm) {
          const distanceKm = Math.round(rawDist * 10) / 10;
          const pairKey = `${personId}|${prev.place.id}|${curr.place.id}`;
          emittedPairsByPerson.add(pairKey);
          const prevLabel = resolveAnchorLabel(prev.event);
          const currLabel = resolveAnchorLabel(curr.event);
          gaps.push({
            id: `gap:intra:${personId}:${prev.event.id}:${curr.event.id}`,
            kind: 'intra_life',
            personId,
            personName: person.full_name,
            relatedPersonId: null,
            relatedPersonName: null,
            fromPlace: prev.place,
            toPlace: curr.place,
            distanceKm,
            fromYear: prev.year,
            toYear: curr.year,
            fromAnchor: {
              year: prev.year,
              label: prevLabel,
              eventId: prev.event.id,
              place: prev.place,
            },
            toAnchor: {
              year: curr.year,
              label: currLabel,
              eventId: curr.event.id,
              place: curr.place,
            },
            windowLabel: formatMigrationWindowLabel(prev.year, prevLabel, curr.year, currLabel),
            epistemicStatus: 'inferred',
          });
        }
        prev = curr;
      }
    }
  }

  if (includeGenerational) {
    const parentChildPairs = new Set<string>();
    const pairs: [string, string][] = [];
    for (let i = 0; i < bundle.kinship.length; i += 1) {
      const edge = bundle.kinship[i];
      if (!edge) {
        continue;
      }
      let parentId: string | null = null;
      let childId: string | null = null;
      if (edge.relation === 'parent') {
        parentId = edge.from;
        childId = edge.to;
      } else if (edge.relation === 'child') {
        parentId = edge.to;
        childId = edge.from;
      }
      if (!parentId || !childId) {
        continue;
      }
      if (personIdFilter && parentId !== personIdFilter) {
        continue;
      }
      if (!eligiblePeople.has(parentId) || !eligiblePeople.has(childId)) {
        continue;
      }
      const key = `${parentId}|${childId}`;
      if (parentChildPairs.has(key)) {
        continue;
      }
      parentChildPairs.add(key);
      pairs.push([parentId, childId]);
    }

    if (pairs.length > 0) {
      // Precompute birth anchors only for children that appear in parent-child pairs
      const birthAnchorByPerson = new Map<string, PersonDatedAnchor | null>();
      const getChildBirthAnchor = (childId: string): PersonDatedAnchor | null => {
        const cached = birthAnchorByPerson.get(childId);
        if (cached !== undefined) {
          return cached;
        }
        const childAnchors = anchorsByPerson.get(childId);
        let found: PersonDatedAnchor | null = null;
        if (childAnchors) {
          for (let i = 0; i < childAnchors.length; i += 1) {
            const a = childAnchors[i];
            if (a && isBirthEventForChild(a.event, childId)) {
              found = a;
              break;
            }
          }
        }
        birthAnchorByPerson.set(childId, found);
        return found;
      };

      const residencePlaceIdxByPerson = new Map<string, Set<number>>();
      for (let i = 0; i < bundle.residence_spans.length; i += 1) {
        const span = bundle.residence_spans[i];
        if (!span) {
          continue;
        }
        const pIdx = placeIdxById.get(span.place_id);
        if (pIdx === undefined || !geocodedPlaces[pIdx]) {
          continue;
        }
        let set = residencePlaceIdxByPerson.get(span.person_id);
        if (!set) {
          set = new Set<number>();
          residencePlaceIdxByPerson.set(span.person_id, set);
        }
        set.add(pIdx);
      }

      for (let i = 0; i < pairs.length; i += 1) {
        const pair = pairs[i];
        if (!pair) {
          continue;
        }
        const [parentId, childId] = pair;
        const parent = peopleById.get(parentId);
        const child = peopleById.get(childId);
        if (!parent || !child) {
          continue;
        }

        const childBirth = getChildBirthAnchor(childId);
        if (!childBirth) {
          continue;
        }

        const childBirthYear = childBirth.year ?? child.birth_year;
        const parentAnchors = anchorsByPerson.get(parentId);
        if (!parentAnchors || parentAnchors.length === 0) {
          continue;
        }

        let parentAlreadyAtChildPlace = false;
        for (let ai = 0; ai < parentAnchors.length; ai += 1) {
          const anchor = parentAnchors[ai];
          if (!anchor) {
            continue;
          }
          if (childBirthYear !== null && anchor.year !== null && anchor.year > childBirthYear) {
            continue;
          }
          if (
            isSameHierarchyIdx(anchor.placeIdx, childBirth.placeIdx) ||
            isWithinOrEqualKm(anchor.placeIdx, childBirth.placeIdx, anchor.place, childBirth.place)
          ) {
            parentAlreadyAtChildPlace = true;
            break;
          }
        }
        if (parentAlreadyAtChildPlace) {
          continue;
        }

        const parentResidencePlaceIdx = residencePlaceIdxByPerson.get(parentId);
        if (parentResidencePlaceIdx) {
          let residedNearChildBirth = false;
          for (const rIdx of parentResidencePlaceIdx) {
            const rPlace = geocodedPlaces[rIdx];
            if (!rPlace) {
              continue;
            }
            if (
              isSameHierarchyIdx(rIdx, childBirth.placeIdx) ||
              isWithinOrEqualKm(rIdx, childBirth.placeIdx, rPlace, childBirth.place)
            ) {
              residedNearChildBirth = true;
              break;
            }
          }
          if (residedNearChildBirth) {
            continue;
          }
        }

        let parentAnchor: PersonDatedAnchor | undefined;
        if (childBirthYear !== null) {
          for (let ai = 0; ai < parentAnchors.length; ai += 1) {
            const anchor = parentAnchors[ai];
            if (anchor && anchor.year !== null && anchor.year <= childBirthYear) {
              parentAnchor = anchor;
            }
          }
          if (!parentAnchor) {
            for (let ai = 0; ai < parentAnchors.length; ai += 1) {
              const anchor = parentAnchors[ai];
              if (anchor && anchor.year === null) {
                parentAnchor = anchor;
                break;
              }
            }
          }
        } else {
          parentAnchor = parentAnchors[0];
        }
        if (!parentAnchor) {
          continue;
        }

        const migrationYears = migrationYearsByPerson.get(parentId);
        const parentAnchorYear = parentAnchor.year;
        if (migrationYears && parentAnchorYear !== null && childBirthYear !== null) {
          let hasMigrationInWindow = false;
          for (let mi = 0; mi < migrationYears.length; mi += 1) {
            const yr = migrationYears[mi] ?? 0;
            if (yr >= parentAnchorYear && yr <= childBirthYear) {
              hasMigrationInWindow = true;
              break;
            }
          }
          if (hasMigrationInWindow) {
            continue;
          }
        }

        const rawDist = haversineKm(
          parentAnchor.place.lat,
          parentAnchor.place.lng,
          childBirth.place.lat,
          childBirth.place.lng
        );

        const pairKey = `${parentId}|${parentAnchor.place.id}|${childBirth.place.id}`;
        if (emittedPairsByPerson.has(pairKey)) {
          continue;
        }
        emittedPairsByPerson.add(pairKey);

        const distanceKm = Math.round(rawDist * 10) / 10;
        const parentAnchorLabel = resolveAnchorLabel(parentAnchor.event);
        gaps.push({
          id: `gap:gen:${parentId}:${childId}:${parentAnchor.event.id}:${childBirth.event.id}`,
          kind: 'generational',
          personId: parentId,
          personName: parent.full_name,
          relatedPersonId: childId,
          relatedPersonName: child.full_name,
          fromPlace: parentAnchor.place,
          toPlace: childBirth.place,
          distanceKm,
          fromYear: parentAnchor.year,
          toYear: childBirthYear,
          fromAnchor: {
            year: parentAnchor.year,
            label: parentAnchorLabel,
            eventId: parentAnchor.event.id,
            place: parentAnchor.place,
          },
          toAnchor: {
            year: childBirthYear,
            label: 'child born',
            eventId: childBirth.event.id,
            place: childBirth.place,
          },
          windowLabel: formatMigrationWindowLabel(
            parentAnchor.year,
            parentAnchorLabel,
            childBirthYear,
            'child born'
          ),
          epistemicStatus: 'inferred',
        });
      }
    }
  }

  gaps.sort((a, b) => {
    const aYear = a.fromYear ?? a.toYear ?? Number.MAX_SAFE_INTEGER;
    const bYear = b.fromYear ?? b.toYear ?? Number.MAX_SAFE_INTEGER;
    return (
      aYear - bYear ||
      fastLocaleCompare(a.personId, b.personId) ||
      fastLocaleCompare(a.toPlace.id, b.toPlace.id) ||
      fastLocaleCompare(a.id, b.id)
    );
  });

  return gaps;
}
