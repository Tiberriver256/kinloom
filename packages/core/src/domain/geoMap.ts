import { haversineMiles } from '../edtf.js';
import type { MapDefaultsConfig, MigrationEraConfig } from '../schemas/config.js';
import type { ArchiveBundle, ArchiveEvent, Person, Place } from '../schemas/entities.js';
import { DEFAULT_MIGRATION_ERAS } from '../schemas/pureHelpers.js';

export interface GeoBounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export interface ProjectedPoint {
  x: number;
  y: number;
}

export interface MigrationStop {
  id: string;
  year: number;
  displayDate: string;
  title: string;
  place: Place;
  personNames: string[];
  personSlugs: string[];
  eventId: string;
  lineageStage: string;
}

export interface MigrationSegment {
  from: MigrationStop;
  to: MigrationStop;
  distanceMiles: number;
}

export type LineageRouteMode = 'per-person' | 'chronological';

export interface NearbyPlaceMarker {
  place: Place;
  distanceMiles: number;
  x: number;
  y: number;
  inRadius: boolean;
}

export function projectLatLng(
  lat: number,
  lng: number,
  bounds: GeoBounds,
  width: number,
  height: number,
  pad = 24
): ProjectedPoint {
  const usableW = Math.max(1, width - pad * 2);
  const usableH = Math.max(1, height - pad * 2);
  const lngSpan = Math.max(0.01, bounds.maxLng - bounds.minLng);
  const latSpan = Math.max(0.01, bounds.maxLat - bounds.minLat);

  const nx = (lng - bounds.minLng) / lngSpan;
  const ny = (bounds.maxLat - lat) / latSpan;

  return {
    x: pad + nx * usableW,
    y: pad + ny * usableH,
  };
}

function eraMatchesPlace(era: MigrationEraConfig, place: Place, year?: number | null): boolean {
  if (era.minLat !== undefined && place.lat < era.minLat) {
    return false;
  }
  if (era.maxLat !== undefined && place.lat > era.maxLat) {
    return false;
  }
  if (era.minLng !== undefined && place.lng < era.minLng) {
    return false;
  }
  if (era.maxLng !== undefined && place.lng > era.maxLng) {
    return false;
  }
  if (year !== undefined && year !== null) {
    if (era.startYear !== undefined && year < era.startYear) {
      return false;
    }
    if (era.endYear !== undefined && year > era.endYear) {
      return false;
    }
  }
  return true;
}

/**
 * Classify a geographic place into a configured migration era from `KinloomSiteConfig.migrationEras`.
 */
export function classifyMigrationStage(
  place: Place,
  migrationEras?: readonly MigrationEraConfig[],
  year?: number | null
): string {
  const eras = migrationEras && migrationEras.length > 0 ? migrationEras : DEFAULT_MIGRATION_ERAS;
  for (const era of eras) {
    if (eraMatchesPlace(era, place, year)) {
      return era.id;
    }
  }
  return 'other';
}

interface CachedGeoEventsIndex {
  readonly eventsRef: ArchiveBundle['events'];
  readonly eventsLen: number;
  readonly sortedGeoEvents: readonly ArchiveEvent[];
  readonly byPersonId: ReadonlyMap<string, readonly ArchiveEvent[]>;
}

const geoEventsIndexCache = new WeakMap<ArchiveBundle, CachedGeoEventsIndex>();

function getOrBuildGeoEventsIndex(bundle: ArchiveBundle): CachedGeoEventsIndex {
  const cached = geoEventsIndexCache.get(bundle);
  if (cached && cached.eventsRef === bundle.events && cached.eventsLen === bundle.events.length) {
    return cached;
  }

  const geoEvents: ArchiveEvent[] = [];
  for (let i = 0; i < bundle.events.length; i += 1) {
    const ev = bundle.events[i];
    if (!ev) {
      continue;
    }
    if ((ev.scope !== 'personal' && ev.scope !== 'family') || !ev.place_id || ev.year === null) {
      continue;
    }
    geoEvents.push(ev);
  }
  geoEvents.sort((a, b) => (a.time_min ?? (a.year ?? 0) * 10_000) - (b.time_min ?? (b.year ?? 0) * 10_000));

  const byPersonId = new Map<string, ArchiveEvent[]>();
  for (let i = 0; i < geoEvents.length; i += 1) {
    const ev = geoEvents[i];
    if (!ev) {
      continue;
    }
    const participants = ev.participants;
    const seen = participants.length > 1 ? new Set<string>() : null;
    for (let j = 0; j < participants.length; j += 1) {
      const pid = participants[j]?.person_id;
      if (!pid || (seen && seen.has(pid))) {
        continue;
      }
      seen?.add(pid);
      let bucket = byPersonId.get(pid);
      if (!bucket) {
        bucket = [];
        byPersonId.set(pid, bucket);
      }
      bucket.push(ev);
    }
  }

  const next: CachedGeoEventsIndex = {
    eventsRef: bundle.events,
    eventsLen: bundle.events.length,
    sortedGeoEvents: geoEvents,
    byPersonId,
  };
  geoEventsIndexCache.set(bundle, next);
  return next;
}

function mergeStopParticipants(
  last: MigrationStop,
  lastSlugSet: Set<string>,
  ev: ArchiveEvent,
  peopleById: ReadonlyMap<string, Person>
): void {
  for (let i = 0; i < ev.participants.length; i += 1) {
    const pt = ev.participants[i];
    if (!pt) {
      continue;
    }
    const p = peopleById.get(pt.person_id);
    if (!p || p.full_name === 'Living' || lastSlugSet.has(p.slug)) {
      continue;
    }
    lastSlugSet.add(p.slug);
    last.personNames.push(p.full_name);
    last.personSlugs.push(p.slug);
  }
}

export interface BuildMigrationStopsOptions {
  personIdFilter?: string | null;
  migrationEras?: readonly MigrationEraConfig[];
}

export function buildMigrationStops(
  bundle: ArchiveBundle,
  placesById: ReadonlyMap<string, Place>,
  peopleById: ReadonlyMap<string, Person>,
  options?: string | null | BuildMigrationStopsOptions
): MigrationStop[] {
  const personIdFilter = typeof options === 'string' || options === null ? options : options?.personIdFilter;
  const migrationEras = typeof options === 'object' && options !== null ? options.migrationEras : undefined;

  const geoIndex = getOrBuildGeoEventsIndex(bundle);
  const candidateEvents = personIdFilter
    ? (geoIndex.byPersonId.get(personIdFilter) ?? [])
    : geoIndex.sortedGeoEvents;

  const stops: MigrationStop[] = [];
  let lastSlugSet: Set<string> | null = null;

  for (let i = 0; i < candidateEvents.length; i += 1) {
    const ev = candidateEvents[i];
    if (!ev || !ev.place_id) {
      continue;
    }
    const place = placesById.get(ev.place_id);
    if (!place || place.place_type === 'country') {
      continue;
    }
    if (!personIdFilter) {
      let hasNonLiving = false;
      for (let j = 0; j < ev.participants.length; j += 1) {
        const pt = ev.participants[j];
        if (!pt) {
          continue;
        }
        const p = peopleById.get(pt.person_id);
        if (p !== undefined && p.full_name !== 'Living') {
          hasNonLiving = true;
          break;
        }
      }
      if (!hasNonLiving) {
        continue;
      }
    }

    const last = stops.length > 0 ? stops[stops.length - 1] : undefined;
    if (last && lastSlugSet) {
      const samePlace = last.place.id === place.id;
      const withinDist =
        samePlace || haversineMiles(last.place.lat, last.place.lng, place.lat, place.lng) < 12;
      if (withinDist && (!personIdFilter || Math.abs((ev.year ?? 0) - last.year) <= 5)) {
        mergeStopParticipants(last, lastSlugSet, ev, peopleById);
        continue;
      }
    }

    const personNames: string[] = [];
    const personSlugs: string[] = [];
    const slugSet = new Set<string>();
    for (let j = 0; j < ev.participants.length; j += 1) {
      const pt = ev.participants[j];
      if (!pt) {
        continue;
      }
      const p = peopleById.get(pt.person_id);
      if (p !== undefined && p.full_name !== 'Living') {
        personNames.push(p.full_name);
        personSlugs.push(p.slug);
        slugSet.add(p.slug);
      }
    }

    stops.push({
      id: `${ev.id}-${place.id}`,
      year: ev.year ?? 0,
      displayDate: ev.display_date,
      title: ev.title,
      place,
      personNames,
      personSlugs,
      eventId: ev.id,
      lineageStage: classifyMigrationStage(place, migrationEras, ev.year),
    });
    lastSlugSet = slugSet;
  }

  return stops;
}

export function buildMigrationSegments(stops: readonly MigrationStop[], minMiles = 15): MigrationSegment[] {
  const segments: MigrationSegment[] = [];
  let from: MigrationStop | undefined;
  for (const to of stops) {
    if (from) {
      const distanceMiles = Math.round(
        haversineMiles(from.place.lat, from.place.lng, to.place.lat, to.place.lng)
      );
      if (distanceMiles >= minMiles) {
        segments.push({ from, to, distanceMiles });
      }
    }
    from = to;
  }
  return segments;
}

export function buildPerPersonMigrationSegments(
  stops: readonly MigrationStop[],
  minMiles = 15
): MigrationSegment[] {
  const segments: MigrationSegment[] = [];
  const lastStopByPerson = new Map<string, MigrationStop>();
  const seenLegs = new Set<string>();

  for (const stop of stops) {
    for (const slug of stop.personSlugs) {
      const prev = lastStopByPerson.get(slug);
      lastStopByPerson.set(slug, stop);
      if (!prev || prev.id === stop.id) {
        continue;
      }
      const distanceMiles = Math.round(
        haversineMiles(prev.place.lat, prev.place.lng, stop.place.lat, stop.place.lng)
      );
      if (distanceMiles < minMiles) {
        continue;
      }
      const legKey = `${prev.id}|${stop.id}`;
      if (seenLegs.has(legKey)) {
        continue;
      }
      seenLegs.add(legKey);
      segments.push({ from: prev, to: stop, distanceMiles });
    }
  }

  return segments;
}

export function computeStopsBounds(
  stops: readonly MigrationStop[],
  mapDefaultsOrMinSpan?: number | Pick<MapDefaultsConfig, 'minSpanDeg' | 'centerLat' | 'centerLng'>
): [[number, number], [number, number]] | null {
  const minSpanDeg =
    typeof mapDefaultsOrMinSpan === 'number'
      ? mapDefaultsOrMinSpan
      : (mapDefaultsOrMinSpan?.minSpanDeg ?? 1.2);

  if (stops.length === 0) {
    if (
      typeof mapDefaultsOrMinSpan === 'object' &&
      mapDefaultsOrMinSpan !== null &&
      mapDefaultsOrMinSpan.centerLat !== undefined &&
      mapDefaultsOrMinSpan.centerLng !== undefined
    ) {
      return [
        [mapDefaultsOrMinSpan.centerLng - minSpanDeg, mapDefaultsOrMinSpan.centerLat - minSpanDeg],
        [mapDefaultsOrMinSpan.centerLng + minSpanDeg, mapDefaultsOrMinSpan.centerLat + minSpanDeg],
      ];
    }
    return null;
  }

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  for (const stop of stops) {
    if (stop.place.lng < minLng) {
      minLng = stop.place.lng;
    }
    if (stop.place.lng > maxLng) {
      maxLng = stop.place.lng;
    }
    if (stop.place.lat < minLat) {
      minLat = stop.place.lat;
    }
    if (stop.place.lat > maxLat) {
      maxLat = stop.place.lat;
    }
  }

  if (maxLng - minLng < minSpanDeg) {
    const midLng = (minLng + maxLng) / 2;
    minLng = midLng - minSpanDeg / 2;
    maxLng = midLng + minSpanDeg / 2;
  }
  if (maxLat - minLat < minSpanDeg) {
    const midLat = (minLat + maxLat) / 2;
    minLat = midLat - minSpanDeg / 2;
    maxLat = midLat + minSpanDeg / 2;
  }

  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

export { ARCHIVAL_LANDMASSES, US_REGION_LINES } from './geoLandmasses.js';
