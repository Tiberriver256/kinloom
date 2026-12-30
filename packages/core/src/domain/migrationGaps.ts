import { haversineMiles } from '../edtf.js';
import { fastLocaleCompare } from '../fastCompare.js';
import type { ArchiveBundle, ArchiveEvent, Person, Place } from '../schemas/entities.js';

/** Default geographic jump threshold in kilometers for {@link detectMigrationGaps}. */
export const DEFAULT_MIGRATION_GAP_MIN_KM = 50;

const KM_PER_STATUTE_MILE = 1.609344;

const MILITARY_OR_WARTIME_RE =
  /\b(military|wartime|war service|army|navy|marines|air force|infantry|regiment|battalion|deployed|deployment|enlist(?:ed|ment)|draft(?:ed)?|stationed|combat|battle of|world war|wwi|wwii|civil war|korean war|vietnam war|garrison|barracks|naval|soldier|tour of duty)\b/i;

const RECORDED_MIGRATION_RE =
  /\b(migrat|immigrat|emigrat|moved|relocat|settled|arrival|arrived|passenger list|ship manifest|naturaliz|homestead)/i;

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
  readonly year: number | null;
  readonly sortKey: number;
  readonly label: string;
  readonly isMigration: boolean;
}

/**
 * Calculates great-circle distance in kilometers between two WGS84 coordinates.
 */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  return haversineMiles(lat1, lng1, lat2, lng2) * KM_PER_STATUTE_MILE;
}

function isLivingPerson(person: Pick<Person, 'is_living' | 'full_name'>): boolean {
  return person.is_living || person.full_name.trim() === 'Living';
}

function isGeocodedPlace(place: Place | undefined): place is Place {
  return place !== undefined && Number.isFinite(place.lat) && Number.isFinite(place.lng);
}

function isSamePlaceHierarchy(
  placeAId: string,
  placeBId: string,
  placeAncestors: Readonly<Record<string, readonly string[]>>
): boolean {
  if (placeAId === placeBId) {
    return true;
  }
  const ancestorsA = placeAncestors[placeAId];
  if (ancestorsA?.includes(placeBId)) {
    return true;
  }
  const ancestorsB = placeAncestors[placeBId];
  return ancestorsB?.includes(placeAId) ?? false;
}

/**
 * Identifies brief military or wartime posting events that should not trigger false migration gaps.
 */
export function isMilitaryOrWartimePostingEvent(
  event: Pick<ArchiveEvent, 'category' | 'title' | 'summary'>
): boolean {
  const category = event.category?.trim().toLowerCase() ?? '';
  if (category === 'birth') {
    return false;
  }
  if (MILITARY_CATEGORIES.has(category)) {
    return true;
  }
  return MILITARY_OR_WARTIME_RE.test(event.title) || MILITARY_OR_WARTIME_RE.test(event.summary);
}

function isRecordedMigrationEvent(event: Pick<ArchiveEvent, 'category' | 'title'>): boolean {
  const category = event.category?.trim().toLowerCase() ?? '';
  if (MIGRATION_CATEGORIES.has(category)) {
    return true;
  }
  return RECORDED_MIGRATION_RE.test(event.title);
}

function resolveAnchorLabel(event: Pick<ArchiveEvent, 'category' | 'event_kind' | 'title'>): string {
  const category = event.category?.trim().toLowerCase() ?? '';
  if (category === 'birth') return 'birth';
  if (category === 'marriage') return 'marriage';
  if (category === 'death') return 'death';
  if (category === 'burial') return 'burial';
  if (category === 'census') return 'census';
  if (category === 'residence') return 'residence';
  if (event.event_kind === 'residence_anchor') return 'residence';

  const title = event.title;
  if (/\b(birth|born)\b/i.test(title)) return 'birth';
  if (/\b(marr|wedding)\b/i.test(title)) return 'marriage';
  if (/\b(death|died)\b/i.test(title)) return 'death';
  if (/\b(burial|buried)\b/i.test(title)) return 'burial';
  if (/\bcensus\b/i.test(title)) return 'census';
  if (/\b(resid|lived|home)\b/i.test(title)) return 'residence';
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
  const category = event.category?.trim().toLowerCase() ?? '';
  const looksLikeBirth = category === 'birth' || /\b(birth|born)\b/i.test(event.title);
  if (!looksLikeBirth) {
    return false;
  }
  return event.participants.some(
    (pt) => pt.person_id === childId && !PARENT_PARTICIPANT_ROLES.has(pt.role.trim().toLowerCase())
  );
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
  for (const person of bundle.people) {
    peopleById.set(person.id, person);
  }

  const placesById = new Map<string, Place>();
  for (const place of bundle.places) {
    placesById.set(place.id, place);
  }

  const anchorsByPerson = new Map<string, PersonDatedAnchor[]>();
  const migrationYearsByPerson = new Map<string, number[]>();
  const migrationSortKeysByPerson = new Map<string, number[]>();

  for (const ev of bundle.events) {
    if (ev.scope !== 'personal' && ev.scope !== 'family') {
      continue;
    }
    if (isMilitaryOrWartimePostingEvent(ev)) {
      continue;
    }
    const isMigration = isRecordedMigrationEvent(ev);
    const hasChronology = ev.year !== null || ev.time_min !== null;
    const sortKey = computeEventSortKey(ev);

    if (isMigration && hasChronology) {
      for (const pt of ev.participants) {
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

    if (!ev.place_id) {
      continue;
    }
    const place = placesById.get(ev.place_id);
    if (!isGeocodedPlace(place)) {
      continue;
    }

    const label = resolveAnchorLabel(ev);
    for (const pt of ev.participants) {
      const person = peopleById.get(pt.person_id);
      if (!person || isLivingPerson(person)) {
        continue;
      }
      if (!hasChronology && !isBirthEventForChild(ev, person.id)) {
        continue;
      }
      let list = anchorsByPerson.get(person.id);
      if (!list) {
        list = [];
        anchorsByPerson.set(person.id, list);
      }
      list.push({
        event: ev,
        place,
        year: ev.year,
        sortKey,
        label,
        isMigration,
      });
    }
  }

  for (const list of anchorsByPerson.values()) {
    list.sort((a, b) => a.sortKey - b.sortKey || fastLocaleCompare(a.event.id, b.event.id));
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
      const datedAnchors = anchors.filter((a) => a.event.year !== null || a.event.time_min !== null);
      const migrationKeys = migrationSortKeysByPerson.get(personId) ?? [];

      let prev: PersonDatedAnchor | undefined;
      for (const curr of datedAnchors) {
        if (!prev) {
          prev = curr;
          continue;
        }
        if (curr.isMigration) {
          prev = curr;
          continue;
        }
        const prevSortKey = prev.sortKey;
        const bridgedByMigration = migrationKeys.some((k) => k > prevSortKey && k <= curr.sortKey);
        if (bridgedByMigration) {
          prev = curr;
          continue;
        }
        if (isSamePlaceHierarchy(prev.place.id, curr.place.id, bundle.place_ancestors)) {
          prev = curr;
          continue;
        }
        const rawDist = haversineKm(prev.place.lat, prev.place.lng, curr.place.lat, curr.place.lng);
        if (rawDist > minDistanceKm) {
          const distanceKm = Math.round(rawDist * 10) / 10;
          const pairKey = `${personId}|${prev.place.id}|${curr.place.id}`;
          emittedPairsByPerson.add(pairKey);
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
              label: prev.label,
              eventId: prev.event.id,
              place: prev.place,
            },
            toAnchor: {
              year: curr.year,
              label: curr.label,
              eventId: curr.event.id,
              place: curr.place,
            },
            windowLabel: formatMigrationWindowLabel(prev.year, prev.label, curr.year, curr.label),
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
    for (const edge of bundle.kinship) {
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
      const key = `${parentId}|${childId}`;
      if (parentChildPairs.has(key)) {
        continue;
      }
      parentChildPairs.add(key);
      pairs.push([parentId, childId]);
    }

    const residencePlaceIdsByPerson = new Map<string, Set<string>>();
    for (const span of bundle.residence_spans) {
      let set = residencePlaceIdsByPerson.get(span.person_id);
      if (!set) {
        set = new Set<string>();
        residencePlaceIdsByPerson.set(span.person_id, set);
      }
      set.add(span.place_id);
    }

    for (const [parentId, childId] of pairs) {
      if (personIdFilter && parentId !== personIdFilter) {
        continue;
      }
      const parent = peopleById.get(parentId);
      const child = peopleById.get(childId);
      if (!parent || !child || isLivingPerson(parent) || isLivingPerson(child)) {
        continue;
      }

      const childAnchors = anchorsByPerson.get(childId) ?? [];
      const childBirth = childAnchors.find((a) => isBirthEventForChild(a.event, childId));
      if (!childBirth) {
        continue;
      }

      const childBirthYear = childBirth.year ?? child.birth_year;
      const parentAnchors = anchorsByPerson.get(parentId) ?? [];
      if (parentAnchors.length === 0) {
        continue;
      }

      const parentAlreadyAtChildPlace = parentAnchors.some((anchor) => {
        if (childBirthYear !== null && anchor.year !== null && anchor.year > childBirthYear) {
          return false;
        }
        if (isSamePlaceHierarchy(anchor.place.id, childBirth.place.id, bundle.place_ancestors)) {
          return true;
        }
        return (
          haversineKm(anchor.place.lat, anchor.place.lng, childBirth.place.lat, childBirth.place.lng) <=
          minDistanceKm
        );
      });
      if (parentAlreadyAtChildPlace) {
        continue;
      }

      const parentResidencePlaceIds = residencePlaceIdsByPerson.get(parentId);
      if (parentResidencePlaceIds) {
        let residedNearChildBirth = false;
        for (const pid of parentResidencePlaceIds) {
          const rPlace = placesById.get(pid);
          if (!isGeocodedPlace(rPlace)) {
            continue;
          }
          if (
            isSamePlaceHierarchy(rPlace.id, childBirth.place.id, bundle.place_ancestors) ||
            haversineKm(rPlace.lat, rPlace.lng, childBirth.place.lat, childBirth.place.lng) <= minDistanceKm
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
        for (const anchor of parentAnchors) {
          if (anchor.year !== null && anchor.year <= childBirthYear) {
            parentAnchor = anchor;
          }
        }
        if (!parentAnchor) {
          parentAnchor = parentAnchors.find((anchor) => anchor.year === null);
        }
      } else {
        parentAnchor = parentAnchors[0];
      }
      if (!parentAnchor) {
        continue;
      }

      const migrationYears = migrationYearsByPerson.get(parentId) ?? [];
      const parentAnchorYear = parentAnchor.year;
      const hasMigrationInWindow =
        parentAnchorYear !== null &&
        childBirthYear !== null &&
        migrationYears.some((yr) => yr >= parentAnchorYear && yr <= childBirthYear);
      if (hasMigrationInWindow) {
        continue;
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
          label: parentAnchor.label,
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
          parentAnchor.label,
          childBirthYear,
          'child born'
        ),
        epistemicStatus: 'inferred',
      });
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
