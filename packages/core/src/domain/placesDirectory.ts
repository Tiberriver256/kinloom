import type { MigrationEraConfig } from '../schemas/config.js';
import type { ArchiveBundle, Person, Place } from '../schemas/entities.js';
import { getMediaPersonIds } from '../schemas/pureHelpers.js';
import { classifyMigrationStage } from './geoMap.js';

export interface PlaceDirectoryEntry {
  place: Place;
  stage: string;
  minYear: number | null;
  maxYear: number | null;
  eventCount: number;
  people: {
    person: Person;
    startYear: number;
    endYear: number;
    firstEventId: string;
  }[];
}

const CENSUS_ARTIFACT_RE =
  /^(?:same\s+(?:place|house)|unknown|rural|(?:[a-z]\s+)?(?:twp|township)|justice\s+precinct|precinct|district|ward|ed|enumeration\s+district)\s*\d*$/i;

const MEDIA_THUMB_PRIORITY: Readonly<Record<string, number>> = {
  portrait: 0,
  family_photo: 1,
};

const censusArtifactPlaceCache = new WeakMap<Place, boolean>();
const canonicalPlaceByMapCache = new WeakMap<ReadonlyMap<string, Place>, WeakMap<Place, Place>>();
const normalizedPlaceKeyCache = new WeakMap<Place, string>();
const PERSON_NAME_COLLATOR = new Intl.Collator(undefined);

function isCensusArtifactPlace(place: Place): boolean {
  let cached = censusArtifactPlaceCache.get(place);
  if (cached === undefined) {
    cached = CENSUS_ARTIFACT_RE.test(place.name.trim());
    censusArtifactPlaceCache.set(place, cached);
  }
  return cached;
}

export function resolveKnownCanonicalPlace(place: Place, placesById: ReadonlyMap<string, Place>): Place {
  if (!isCensusArtifactPlace(place)) {
    return place;
  }
  let perMap = canonicalPlaceByMapCache.get(placesById);
  if (perMap) {
    const cached = perMap.get(place);
    if (cached !== undefined) {
      return cached;
    }
  } else {
    perMap = new WeakMap();
    canonicalPlaceByMapCache.set(placesById, perMap);
  }
  let current: Place = place;
  const visited = new Set<string>([place.id]);
  while (isCensusArtifactPlace(current)) {
    const parentId = current.parent_id;
    if (!parentId || visited.has(parentId)) {
      break;
    }
    visited.add(parentId);
    const parent = placesById.get(parentId);
    if (!parent || parent.place_type === 'country' || parent.place_type === 'state') {
      break;
    }
    current = parent;
  }
  perMap.set(place, current);
  return current;
}

export function resolveCanonicalPlace(
  place: Place | undefined,
  placesById: ReadonlyMap<string, Place>
): Place | null {
  if (!place) {
    return null;
  }
  return resolveKnownCanonicalPlace(place, placesById);
}

/**
 * Pick the best photographic avatar thumbnail per person across explicit `thumb_url`/`portrait_url`
 * and linked `portrait` / `family_photo` media (supports both `person_id` and `person_ids[]`).
 * Non-portrait media (`milestone`, `headstone`, `record_scan`, `document_scan`, video, audio) are excluded.
 */
export function buildPersonThumbMap(bundle: ArchiveBundle): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of bundle.people) {
    const portrait = p.thumb_url || p.portrait_url;
    if (portrait) {
      map.set(p.id, portrait);
    }
  }
  const media = bundle.media;
  if (!media || media.length === 0) {
    return map;
  }
  const bestRank = new Map<string, number>();
  for (const item of media) {
    const rank = MEDIA_THUMB_PRIORITY[item.kind];
    if (rank === undefined) {
      continue;
    }
    for (const pid of getMediaPersonIds(item)) {
      if (map.has(pid) && !bestRank.has(pid)) {
        continue;
      }
      const prev = bestRank.get(pid);
      if (prev === undefined || rank < prev) {
        bestRank.set(pid, rank);
        map.set(pid, item.thumb_file || item.file);
      }
    }
  }
  return map;
}

export function classifyPlaceStage(place: Place, migrationEras?: readonly MigrationEraConfig[]): string {
  return classifyMigrationStage(place, migrationEras);
}

function getNormalizedPlaceKey(p: Place): string {
  let cached = normalizedPlaceKeyCache.get(p);
  if (cached === undefined) {
    cached = p.full_name
      .toLowerCase()
      .replace(/,\s*(?:usa|united states|u\.s\.a\.|united kingdom|u\.k\.|uk)$/i, '')
      .replaceAll(/\b(?:district|parish|county|co\.|twp\.?|township)\b/gi, '')
      .replaceAll(/\s*,\s*/g, ', ')
      .replaceAll(/(?:,\s*){2,}/g, ', ')
      .replaceAll(/\s+/g, ' ')
      .replaceAll(/^,\s*|,\s*$/g, '')
      .trim();
    normalizedPlaceKeyCache.set(p, cached);
  }
  return cached;
}

interface CachedPlacesDirectoryMemo {
  readonly eventsRef: ArchiveBundle['events'];
  readonly spansRef: ArchiveBundle['residence_spans'];
  readonly placesByIdRef: ReadonlyMap<string, Place>;
  readonly peopleByIdRef: ReadonlyMap<string, Person>;
  readonly migrationErasRef: readonly MigrationEraConfig[] | undefined;
  readonly entries: readonly PlaceDirectoryEntry[];
}

const placesDirectoryCache = new WeakMap<ArchiveBundle, CachedPlacesDirectoryMemo>();

function clonePlacesDirectoryEntries(entries: readonly PlaceDirectoryEntry[]): PlaceDirectoryEntry[] {
  return entries.map((e) => ({
    place: e.place,
    stage: e.stage,
    minYear: e.minYear,
    maxYear: e.maxYear,
    eventCount: e.eventCount,
    people: e.people.slice(),
  }));
}

export function buildPlacesDirectory(
  bundle: ArchiveBundle,
  placesById: ReadonlyMap<string, Place>,
  peopleById: ReadonlyMap<string, Person>,
  migrationEras?: readonly MigrationEraConfig[]
): PlaceDirectoryEntry[] {
  const cached = placesDirectoryCache.get(bundle);
  if (
    cached &&
    cached.eventsRef === bundle.events &&
    cached.spansRef === bundle.residence_spans &&
    cached.placesByIdRef === placesById &&
    cached.peopleByIdRef === peopleById &&
    cached.migrationErasRef === migrationEras
  ) {
    return clonePlacesDirectoryEntries(cached.entries);
  }

  interface PlaceDirBucket {
    place: Place;
    eventCount: number;
    minYear: number | null;
    maxYear: number | null;
    byPerson: Map<string, { person: Person; startYear: number; endYear: number; firstEventId: string }>;
  }

  const mapByKey = new Map<string, PlaceDirBucket>();
  const bucketByPlace = new Map<Place, PlaceDirBucket>();

  const ensure = (place: Place): PlaceDirBucket => {
    const direct = bucketByPlace.get(place);
    if (direct !== undefined) {
      return direct;
    }
    const key = getNormalizedPlaceKey(place);
    let rec = mapByKey.get(key);
    if (!rec) {
      rec = {
        place,
        eventCount: 0,
        minYear: null,
        maxYear: null,
        byPerson: new Map(),
      };
      mapByKey.set(key, rec);
    } else if (place.full_name.length > rec.place.full_name.length) {
      rec.place = place;
    }
    bucketByPlace.set(place, rec);
    return rec;
  };

  for (const ev of bundle.events) {
    if (ev.scope !== 'personal' && ev.scope !== 'family') {
      continue;
    }
    const placeId = ev.place_id;
    if (!placeId) {
      continue;
    }
    const place = resolveCanonicalPlace(placesById.get(placeId), placesById);
    if (!place || place.place_type === 'country' || place.place_type === 'state') {
      continue;
    }

    const rec = ensure(place);
    rec.eventCount += 1;

    const evYear = ev.year;
    if (evYear !== null) {
      if (rec.minYear === null || evYear < rec.minYear) {
        rec.minYear = evYear;
      }
      if (rec.maxYear === null || evYear > rec.maxYear) {
        rec.maxYear = evYear;
      }
    }

    for (const pt of ev.participants) {
      const person = peopleById.get(pt.person_id);
      if (!person || (person.is_living && person.full_name === 'Living')) {
        continue;
      }
      const y = evYear ?? person.birth_year ?? 0;
      const cur = rec.byPerson.get(person.id);
      if (cur) {
        if (y > 0 && (cur.startYear === 0 || y < cur.startYear)) {
          cur.startYear = y;
          cur.firstEventId = ev.id;
        }
        if (y > cur.endYear) {
          cur.endYear = y;
        }
      } else {
        rec.byPerson.set(person.id, {
          person,
          startYear: y,
          endYear: y,
          firstEventId: ev.id,
        });
      }
    }
  }

  for (const span of bundle.residence_spans) {
    const place = resolveCanonicalPlace(placesById.get(span.place_id), placesById);
    if (!place || place.place_type === 'country' || place.place_type === 'state') {
      continue;
    }
    const person = peopleById.get(span.person_id);
    if (!person || (person.is_living && person.full_name === 'Living')) {
      continue;
    }

    const rec = ensure(place);
    const sStart = span.start_year;
    const sEnd = span.end_year;
    if (sStart !== null && (rec.minYear === null || sStart < rec.minYear)) {
      rec.minYear = sStart;
    }
    if (sEnd !== null && (rec.maxYear === null || sEnd > rec.maxYear)) {
      rec.maxYear = sEnd;
    }
    const cur = rec.byPerson.get(person.id);
    if (cur) {
      if (sStart !== null && (cur.startYear === 0 || sStart < cur.startYear)) {
        cur.startYear = sStart;
      }
      if (sEnd !== null && sEnd > cur.endYear) {
        cur.endYear = sEnd;
      }
    } else {
      rec.byPerson.set(person.id, {
        person,
        startYear: sStart ?? 0,
        endYear: sEnd ?? sStart ?? 0,
        firstEventId: span.from_event_id,
      });
    }
  }

  const entries: PlaceDirectoryEntry[] = [];
  for (const rec of mapByKey.values()) {
    const people = [...rec.byPerson.values()].sort(
      (a, b) =>
        a.startYear - b.startYear || PERSON_NAME_COLLATOR.compare(a.person.full_name, b.person.full_name)
    );
    entries.push({
      place: rec.place,
      stage: classifyPlaceStage(rec.place, migrationEras),
      minYear: rec.minYear,
      maxYear: rec.maxYear,
      eventCount: rec.eventCount,
      people,
    });
  }

  entries.sort(
    (a, b) =>
      b.people.length - a.people.length ||
      b.eventCount - a.eventCount ||
      PERSON_NAME_COLLATOR.compare(a.place.full_name, b.place.full_name)
  );

  placesDirectoryCache.set(bundle, {
    eventsRef: bundle.events,
    spansRef: bundle.residence_spans,
    placesByIdRef: placesById,
    peopleByIdRef: peopleById,
    migrationErasRef: migrationEras,
    entries,
  });

  return clonePlacesDirectoryEntries(entries);
}
