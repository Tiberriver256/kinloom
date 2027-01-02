import type {
  LineageRouteMode,
  MapDefaultsConfig,
  MigrationSegment,
  MigrationStop,
  Place,
} from '@kinloom/core';
import { computeStopsBounds, parseTimeYearParam } from '@kinloom/core';
import type { Feature, FeatureCollection } from 'geojson';

export const SOURCE_ID = 'kinloom-migration';
export const STOP_LAYER_ID = 'migration-stops';

export type MapBasemapStyle = 'modern' | 'historical';

export type HistoricalMapStatus =
  { kind: 'modern' } | { kind: 'pending' } | { kind: 'retrying' } | { kind: 'ready' } | { kind: 'failed' };

export interface MapSearchQueryState {
  readonly person: string | null;
  readonly era: string | null;
  readonly stop: string | null;
  readonly year: number | null;
  readonly mode: LineageRouteMode;
  readonly place: string | null;
}

export function parseMapSearchParams(searchParams: URLSearchParams): MapSearchQueryState {
  const person = searchParams.get('person')?.trim() || null;
  const era = searchParams.get('era')?.trim() || null;
  const stop = searchParams.get('stop')?.trim() || null;
  const year = parseTimeYearParam(searchParams.get('year'));
  const rawMode = searchParams.get('mode')?.trim();
  const mode: LineageRouteMode = rawMode === 'chronological' ? 'chronological' : 'per-person';
  const place = searchParams.get('place')?.trim() || null;
  return { person, era, stop, year, mode, place };
}

export function buildMapSearchParams(state: {
  readonly personSlugOrId: string;
  readonly eraId: string;
  readonly stopId: string | null;
  readonly year: number | null;
  readonly mode: LineageRouteMode;
}): URLSearchParams {
  const next = new URLSearchParams();
  if (state.personSlugOrId !== 'all') {
    next.set('person', state.personSlugOrId);
  }
  if (state.eraId !== 'all') {
    next.set('era', state.eraId);
  }
  if (state.mode !== 'per-person') {
    next.set('mode', state.mode);
  }
  if (state.stopId !== null) {
    next.set('stop', state.stopId);
  }
  if (state.year !== null) {
    next.set('year', String(state.year));
  }
  return next;
}

export function normalizeLongitude(lng: number): number {
  if (lng >= -180 && lng <= 180) {
    return lng;
  }
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lng > 0 ? 180 : wrapped;
}

export function unwrapSegmentLongitudes(startLng: number, endLng: number): readonly [number, number] {
  const start = normalizeLongitude(startLng);
  const end = normalizeLongitude(endLng);
  let delta = end - start;
  if (delta > 180) {
    delta -= 360;
  } else if (delta < -180) {
    delta += 360;
  }
  return [start, start + delta] as const;
}

function clampLatitude(lat: number): number {
  return Math.max(-85, Math.min(85, lat));
}

const routeArcMemo = new WeakMap<Place, WeakMap<Place, [number, number][]>>();

export function routeArc(from: Place, to: Place): [number, number][] {
  const byFrom = routeArcMemo.get(from);
  const cached = byFrom?.get(to);
  if (cached) {
    return cached;
  }

  const [startLng, endLng] = unwrapSegmentLongitudes(from.lng, to.lng);
  const startLat = clampLatitude(from.lat);
  const endLat = clampLatitude(to.lat);
  const span = Math.hypot(endLng - startLng, endLat - startLat);
  const bow = Math.min(7, Math.max(0.4, span * 0.14));
  const controlLng = (startLng + endLng) / 2;
  const controlLat = Math.max(-82, Math.min(82, (startLat + endLat) / 2 + bow));
  const steps = 32;
  const coordinates: [number, number][] = [];
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const u = 1 - t;
    coordinates.push([
      u * u * startLng + 2 * u * t * controlLng + t * t * endLng,
      clampLatitude(u * u * startLat + 2 * u * t * controlLat + t * t * endLat),
    ]);
  }

  if (byFrom) {
    byFrom.set(to, coordinates);
  } else {
    const inner = new WeakMap<Place, [number, number][]>();
    inner.set(to, coordinates);
    routeArcMemo.set(from, inner);
  }
  return coordinates;
}

export function wantsLabel(
  index: number,
  count: number,
  stopId: string,
  selectedStopId: string | null,
  personFilter: string
): boolean {
  if (stopId === selectedStopId) {
    return true;
  }
  if (personFilter !== 'all') {
    return true;
  }
  return index === 0 || index === count - 1;
}

export function resolveStopLabelAnchor(lng: number, minLng: number, maxLng: number): 'left' | 'right' {
  const span = maxLng - minLng;
  if (span < 4) {
    return 'left';
  }
  const normalized = (lng - minLng) / span;
  return normalized >= 0.72 ? 'right' : 'left';
}

interface OverlayCacheEntry {
  readonly stops: readonly MigrationStop[];
  readonly visibleStops: readonly MigrationStop[];
  readonly segments: readonly MigrationSegment[];
  readonly allSegments: readonly MigrationSegment[];
  readonly stepIndex: number;
  readonly selectedStopId: string | null;
  readonly personFilter: string;
  readonly stageColors: ReadonlyMap<string, string>;
  readonly collection: FeatureCollection;
}

let lastOverlayCache: OverlayCacheEntry | null = null;

export function buildFamilyOverlay(input: {
  readonly stops: readonly MigrationStop[];
  readonly visibleStops: readonly MigrationStop[];
  readonly segments: readonly MigrationSegment[];
  readonly allSegments: readonly MigrationSegment[];
  readonly stepIndex: number;
  readonly selectedStopId: string | null;
  readonly personFilter: string;
  readonly stageColors: ReadonlyMap<string, string>;
}): FeatureCollection {
  if (
    lastOverlayCache &&
    lastOverlayCache.stops === input.stops &&
    lastOverlayCache.visibleStops === input.visibleStops &&
    lastOverlayCache.segments === input.segments &&
    lastOverlayCache.allSegments === input.allSegments &&
    lastOverlayCache.stepIndex === input.stepIndex &&
    lastOverlayCache.selectedStopId === input.selectedStopId &&
    lastOverlayCache.personFilter === input.personFilter &&
    lastOverlayCache.stageColors === input.stageColors
  ) {
    return lastOverlayCache.collection;
  }

  const features: Feature[] = [];
  const stepping = input.stepIndex >= 0;

  // Compute longitudinal extent across the full route stops (fallback to visibleStops)
  // so stepping to Stop 1 on the eastern edge still anchors inward ('right') instead of clipping.
  const extentStops = input.stops.length > 0 ? input.stops : input.visibleStops;
  let minStopLng = Infinity;
  let maxStopLng = -Infinity;
  for (const stop of extentStops) {
    const lng = normalizeLongitude(stop.place.lng);
    if (lng < minStopLng) {
      minStopLng = lng;
    }
    if (lng > maxStopLng) {
      maxStopLng = lng;
    }
  }

  if (stepping) {
    for (const segment of input.allSegments) {
      features.push({
        type: 'Feature',
        properties: { kind: 'guide' },
        geometry: {
          type: 'LineString',
          coordinates: routeArc(segment.from.place, segment.to.place),
        },
      });
    }
    for (const stop of input.stops.slice(input.visibleStops.length)) {
      features.push({
        type: 'Feature',
        properties: { kind: 'future', id: stop.id },
        geometry: { type: 'Point', coordinates: [stop.place.lng, stop.place.lat] },
      });
    }
  }

  for (const [index, segment] of input.segments.entries()) {
    features.push({
      type: 'Feature',
      properties: {
        kind: 'route',
        dashed: segment.distanceMiles > 2000,
        latest: stepping && index === input.segments.length - 1,
      },
      geometry: {
        type: 'LineString',
        coordinates: routeArc(segment.from.place, segment.to.place),
      },
    });
  }

  for (const [index, stop] of input.visibleStops.entries()) {
    const labelAnchor =
      Number.isFinite(minStopLng) && Number.isFinite(maxStopLng)
        ? resolveStopLabelAnchor(normalizeLongitude(stop.place.lng), minStopLng, maxStopLng)
        : 'left';
    const stageColor = input.stageColors.get(stop.lineageStage);
    features.push({
      type: 'Feature',
      properties: {
        kind: 'stop',
        id: stop.id,
        ...(stageColor !== undefined ? { color: stageColor } : {}),
        label: `${stop.year} · ${stop.place.name}`,
        labelAnchor,
        selected: stop.id === input.selectedStopId,
        showLabel: wantsLabel(
          index,
          input.visibleStops.length,
          stop.id,
          input.selectedStopId,
          input.personFilter
        ),
      },
      geometry: { type: 'Point', coordinates: [stop.place.lng, stop.place.lat] },
    });
  }

  const collection: FeatureCollection = { type: 'FeatureCollection', features };
  lastOverlayCache = {
    stops: input.stops,
    visibleStops: input.visibleStops,
    segments: input.segments,
    allSegments: input.allSegments,
    stepIndex: input.stepIndex,
    selectedStopId: input.selectedStopId,
    personFilter: input.personFilter,
    stageColors: input.stageColors,
    collection,
  };
  return collection;
}

interface StaticOverlayCacheEntry {
  readonly stops: readonly MigrationStop[];
  readonly allSegments: readonly MigrationSegment[];
  readonly personFilter: string;
  readonly stageColors: ReadonlyMap<string, string>;
  readonly collection: FeatureCollection;
  readonly segmentToStopIndex: readonly number[];
}

let lastStaticOverlayCache: StaticOverlayCacheEntry | null = null;

/**
 * Builds the static GeoJSON FeatureCollection for all stops and route arcs in the
 * current person/era filter. Transient selection (`selectedStopId`) and playback
 * stepping (`stepIndex`) are driven entirely on the GPU via `setFeatureState` and
 * `setFilter`, so clicking stops or stepping playback issues zero `source.setData()`.
 */
export function buildStaticFamilyOverlay(input: {
  readonly stops: readonly MigrationStop[];
  readonly allSegments: readonly MigrationSegment[];
  readonly personFilter: string;
  readonly stageColors: ReadonlyMap<string, string>;
}): { readonly collection: FeatureCollection; readonly segmentToStopIndex: readonly number[] } {
  if (
    lastStaticOverlayCache &&
    lastStaticOverlayCache.stops === input.stops &&
    lastStaticOverlayCache.allSegments === input.allSegments &&
    lastStaticOverlayCache.personFilter === input.personFilter &&
    lastStaticOverlayCache.stageColors === input.stageColors
  ) {
    return {
      collection: lastStaticOverlayCache.collection,
      segmentToStopIndex: lastStaticOverlayCache.segmentToStopIndex,
    };
  }

  const features: Feature[] = [];
  const stopIndexById = new Map<string, number>();
  let minStopLng = Infinity;
  let maxStopLng = -Infinity;
  for (let i = 0; i < input.stops.length; i += 1) {
    const stop = input.stops[i];
    if (!stop) {
      continue;
    }
    stopIndexById.set(stop.id, i);
    const lng = normalizeLongitude(stop.place.lng);
    if (lng < minStopLng) {
      minStopLng = lng;
    }
    if (lng > maxStopLng) {
      maxStopLng = lng;
    }
  }

  const segmentToStopIndex: number[] = new Array<number>(input.allSegments.length);
  for (let index = 0; index < input.allSegments.length; index += 1) {
    const segment = input.allSegments[index];
    if (!segment) {
      continue;
    }
    const toStopIndex = stopIndexById.get(segment.to.id) ?? index + 1;
    segmentToStopIndex[index] = toStopIndex;
    features.push({
      type: 'Feature',
      properties: {
        kind: 'route',
        segIndex: index,
        toStopIndex,
        dashed: segment.distanceMiles > 2000,
        latest: false,
      },
      geometry: {
        type: 'LineString',
        coordinates: routeArc(segment.from.place, segment.to.place),
      },
    });
  }

  const count = input.stops.length;
  for (let index = 0; index < count; index += 1) {
    const stop = input.stops[index];
    if (!stop) {
      continue;
    }
    const labelAnchor =
      Number.isFinite(minStopLng) && Number.isFinite(maxStopLng)
        ? resolveStopLabelAnchor(normalizeLongitude(stop.place.lng), minStopLng, maxStopLng)
        : 'left';
    const stageColor = input.stageColors.get(stop.lineageStage);
    features.push({
      type: 'Feature',
      id: stop.id,
      properties: {
        kind: 'stop',
        id: stop.id,
        stopIndex: index,
        ...(stageColor !== undefined ? { color: stageColor } : {}),
        label: `${stop.year} · ${stop.place.name}`,
        labelAnchor,
        selected: false,
        showLabel: input.personFilter !== 'all' || index === 0 || index === count - 1,
      },
      geometry: { type: 'Point', coordinates: [stop.place.lng, stop.place.lat] },
    });
  }

  const collection: FeatureCollection = { type: 'FeatureCollection', features };
  lastStaticOverlayCache = {
    stops: input.stops,
    allSegments: input.allSegments,
    personFilter: input.personFilter,
    stageColors: input.stageColors,
    collection,
    segmentToStopIndex,
  };
  return { collection, segmentToStopIndex };
}

export function computeAntimeridianSafeBounds(
  stops: readonly MigrationStop[],
  mapDefaults: MapDefaultsConfig
): [[number, number], [number, number]] | null {
  if (stops.length === 0) {
    return computeStopsBounds([], mapDefaults);
  }

  const minSpanDeg = mapDefaults.minSpanDeg ?? 1.2;
  const sortedLngs = stops.map((stop) => normalizeLongitude(stop.place.lng)).toSorted((a, b) => a - b);

  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const stop of stops) {
    const lat = clampLatitude(stop.place.lat);
    if (lat < minLat) {
      minLat = lat;
    }
    if (lat > maxLat) {
      maxLat = lat;
    }
  }

  const firstLng = sortedLngs[0] ?? 0;
  const lastLng = sortedLngs[sortedLngs.length - 1] ?? firstLng;
  let largestGap = firstLng + 360 - lastLng;
  let gapStartIndex = 0;
  for (let i = 1; i < sortedLngs.length; i += 1) {
    const curLng = sortedLngs[i];
    const prevLng = sortedLngs[i - 1];
    if (curLng === undefined || prevLng === undefined) continue;
    const gap = curLng - prevLng;
    if (gap > largestGap) {
      largestGap = gap;
      gapStartIndex = i;
    }
  }

  let minLng = gapStartIndex === 0 ? firstLng : (sortedLngs[gapStartIndex] ?? firstLng);
  let maxLng = gapStartIndex === 0 ? lastLng : (sortedLngs[gapStartIndex - 1] ?? lastLng) + 360;

  if ((minLng + maxLng) / 2 > 180) {
    minLng -= 360;
    maxLng -= 360;
  }

  if (maxLng - minLng < minSpanDeg) {
    const midLng = (minLng + maxLng) / 2;
    minLng = midLng - minSpanDeg / 2;
    maxLng = midLng + minSpanDeg / 2;
  }
  if (maxLat - minLat < minSpanDeg) {
    const midLat = (minLat + maxLat) / 2;
    minLat = Math.max(-82, midLat - minSpanDeg / 2);
    maxLat = Math.min(82, midLat + minSpanDeg / 2);
  }

  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

export function computeDefaultMapBounds(
  stops: readonly MigrationStop[],
  mapDefaults: MapDefaultsConfig
): [[number, number], [number, number]] {
  const computed = computeAntimeridianSafeBounds(stops, mapDefaults);
  if (computed) {
    return computed;
  }
  const { centerLng, centerLat, minSpanDeg } = mapDefaults;
  const span = Math.max(4, minSpanDeg * 4);
  return [
    [centerLng - span, centerLat - span],
    [centerLng + span, centerLat + span],
  ];
}
