import type { LayerSpecification, Map as MapLibreMap, StyleSpecification } from 'maplibre-gl';
import {
  getOfflineBasemapPalette,
  OFFLINE_BASEMAP_LAYER_IDS,
  OFFLINE_BASEMAP_SOURCE_IDS,
  OFFLINE_GRATICULE_GEOJSON,
  OFFLINE_INLAND_WATER_GEOJSON,
  OFFLINE_LAND_GEOJSON,
} from '../lib/mapOfflineBasemap.js';

export const OPENFREEMAP_ORIGIN = 'https://tiles.openfreemap.org';
export const OPENFREEMAP_PLANET_URL = 'https://tiles.openfreemap.org/planet';
export const OPENFREEMAP_GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
export const OPENFREEMAP_SOURCE_ID = 'openmaptiles';

export const ARCHIVAL_BASEMAP_FONTS = {
  regular: ['Noto Sans Regular'],
  bold: ['Noto Sans Bold'],
} as const;

export const ARCHIVAL_BASEMAP_LAYER_IDS = {
  landuseResidential: 'kinloom-archival-landuse-residential',
  park: 'kinloom-archival-park',
  landcoverWood: 'kinloom-archival-landcover-wood',
  water: 'kinloom-archival-water',
  waterway: 'kinloom-archival-waterway',
  roadMinor: 'kinloom-archival-road-minor',
  roadMajor: 'kinloom-archival-road-major',
  boundaryCounty: 'kinloom-archival-boundary-county',
  boundaryState: 'kinloom-archival-boundary-state',
  boundaryCountry: 'kinloom-archival-boundary-country',
  boundaryDisputed: 'kinloom-archival-boundary-disputed',
  waterName: 'kinloom-archival-water-name',
  labelTown: 'kinloom-archival-label-town',
  labelCity: 'kinloom-archival-label-city',
  labelState: 'kinloom-archival-label-state',
  labelCountry: 'kinloom-archival-label-country',
} as const;

const OFFLINE_FALLBACK_OVERLAY_LAYER_IDS = [
  OFFLINE_BASEMAP_LAYER_IDS.graticule,
  OFFLINE_BASEMAP_LAYER_IDS.landFill,
  OFFLINE_BASEMAP_LAYER_IDS.coastline,
  OFFLINE_BASEMAP_LAYER_IDS.inlandWaterFill,
  OFFLINE_BASEMAP_LAYER_IDS.inlandWaterShore,
] as const;

export interface ArchivalBasemapPalette {
  readonly land: string;
  readonly water: string;
  readonly waterway: string;
  readonly park: string;
  readonly wood: string;
  readonly residential: string;
  readonly boundaryCountry: string;
  readonly boundaryState: string;
  readonly boundaryCounty: string;
  readonly roadMajor: string;
  readonly roadMinor: string;
  readonly labelCountry: string;
  readonly labelState: string;
  readonly labelCity: string;
  readonly labelTown: string;
  readonly labelWater: string;
  readonly labelHalo: string;
  readonly waterHalo: string;
}

export const ARCHIVAL_BASEMAP_PALETTES: Readonly<{
  light: ArchivalBasemapPalette;
  dark: ArchivalBasemapPalette;
}> = {
  light: {
    land: '#F5EFE2',
    water: '#D4E1E8',
    waterway: '#B9CEDB',
    park: '#E7E6D5',
    wood: '#E2E3CE',
    residential: '#EDE5D5',
    boundaryCountry: '#8A7963',
    boundaryState: '#A4927B',
    boundaryCounty: '#C2B49F',
    roadMajor: '#D6C9B4',
    roadMinor: '#E2D7C5',
    labelCountry: '#4E4335',
    labelState: '#6A5B49',
    labelCity: '#3D342A',
    labelTown: '#574B3E',
    labelWater: '#486376',
    labelHalo: '#F5EFE2',
    waterHalo: '#D4E1E8',
  },
  dark: {
    land: '#23201C',
    water: '#131F2B',
    waterway: '#1F3448',
    park: '#272B23',
    wood: '#252A22',
    residential: '#2A2621',
    boundaryCountry: '#918573',
    boundaryState: '#6F6556',
    boundaryCounty: '#524B40',
    roadMajor: '#423C34',
    roadMinor: '#35302A',
    labelCountry: '#D7CEC0',
    labelState: '#ACA293',
    labelCity: '#E4DDD0',
    labelTown: '#C7BEB0',
    labelWater: '#86AAC6',
    labelHalo: '#23201C',
    waterHalo: '#131F2B',
  },
};

export function getArchivalBasemapPalette(isDark: boolean): ArchivalBasemapPalette {
  return isDark ? ARCHIVAL_BASEMAP_PALETTES.dark : ARCHIVAL_BASEMAP_PALETTES.light;
}

const ENGLISH_PLACE_NAME_EXPR: LayerSpecification extends never ? never : unknown[] = [
  'coalesce',
  ['get', 'name:en'],
  ['get', 'name_en'],
  ['get', 'name'],
];

/**
 * Builds a synchronous, inline archival OpenStreetMap style backed by OpenFreeMap
 * vector tiles (`openmaptiles`) with Kinloom's lightweight offline continent and
 * Great Lakes polygons underneath for immediate frame-1 painting and offline fallback.
 */
export function buildFastArchivalStyle(isDark = false): StyleSpecification {
  const palette = getArchivalBasemapPalette(isDark);
  const offline = getOfflineBasemapPalette(isDark);

  return {
    version: 8,
    name: isDark ? 'kinloom-archival-dark' : 'kinloom-archival-light',
    glyphs: OPENFREEMAP_GLYPHS_URL,
    sources: {
      [OFFLINE_BASEMAP_SOURCE_IDS.graticule]: {
        type: 'geojson',
        data: OFFLINE_GRATICULE_GEOJSON,
      },
      [OFFLINE_BASEMAP_SOURCE_IDS.land]: {
        type: 'geojson',
        data: OFFLINE_LAND_GEOJSON,
      },
      [OFFLINE_BASEMAP_SOURCE_IDS.inlandWater]: {
        type: 'geojson',
        data: OFFLINE_INLAND_WATER_GEOJSON,
      },
      [OPENFREEMAP_SOURCE_ID]: {
        type: 'vector',
        url: OPENFREEMAP_PLANET_URL,
      },
    },
    layers: [
      {
        id: OFFLINE_BASEMAP_LAYER_IDS.background,
        type: 'background',
        paint: { 'background-color': palette.water },
      },
      {
        id: OFFLINE_BASEMAP_LAYER_IDS.graticule,
        type: 'line',
        source: OFFLINE_BASEMAP_SOURCE_IDS.graticule,
        paint: {
          'line-color': offline.graticule,
          'line-width': 0.75,
          'line-opacity': offline.graticuleOpacity,
          'line-dasharray': [2, 3],
        },
      },
      {
        id: OFFLINE_BASEMAP_LAYER_IDS.landFill,
        type: 'fill',
        source: OFFLINE_BASEMAP_SOURCE_IDS.land,
        paint: {
          'fill-color': palette.land,
        },
      },
      {
        id: OFFLINE_BASEMAP_LAYER_IDS.coastline,
        type: 'line',
        source: OFFLINE_BASEMAP_SOURCE_IDS.land,
        paint: {
          'line-color': offline.coastline,
          'line-width': 1.1,
          'line-opacity': offline.coastlineOpacity,
        },
      },
      {
        id: OFFLINE_BASEMAP_LAYER_IDS.inlandWaterFill,
        type: 'fill',
        source: OFFLINE_BASEMAP_SOURCE_IDS.inlandWater,
        paint: {
          'fill-color': palette.water,
        },
      },
      {
        id: OFFLINE_BASEMAP_LAYER_IDS.inlandWaterShore,
        type: 'line',
        source: OFFLINE_BASEMAP_SOURCE_IDS.inlandWater,
        paint: {
          'line-color': offline.coastline,
          'line-width': 0.9,
          'line-opacity': offline.coastlineOpacity,
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.landuseResidential,
        type: 'fill',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'landuse',
        minzoom: 9,
        filter: [
          'all',
          ['match', ['geometry-type'], ['MultiPolygon', 'Polygon'], true, false],
          ['==', ['get', 'class'], 'residential'],
        ],
        paint: {
          'fill-color': palette.residential,
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.25, 12, 0.7],
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.park,
        type: 'fill',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'park',
        minzoom: 5,
        filter: ['match', ['geometry-type'], ['MultiPolygon', 'Polygon'], true, false],
        paint: {
          'fill-color': palette.park,
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0.25, 10, 0.55],
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.landcoverWood,
        type: 'fill',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'landcover',
        minzoom: 7,
        filter: [
          'all',
          ['match', ['geometry-type'], ['MultiPolygon', 'Polygon'], true, false],
          ['==', ['get', 'class'], 'wood'],
        ],
        paint: {
          'fill-color': palette.wood,
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 7, 0.15, 11, 0.45],
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.water,
        type: 'fill',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'water',
        filter: [
          'all',
          ['match', ['geometry-type'], ['MultiPolygon', 'Polygon'], true, false],
          ['!=', ['get', 'brunnel'], 'tunnel'],
        ],
        paint: {
          'fill-antialias': true,
          'fill-color': palette.water,
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.waterway,
        type: 'line',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'waterway',
        minzoom: 5,
        filter: [
          'all',
          ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
          ['!=', ['get', 'brunnel'], 'tunnel'],
        ],
        layout: {
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': palette.waterway,
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.6, 8, 1.1, 12, 2.2],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0.55, 9, 0.9],
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.roadMinor,
        type: 'line',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'transportation',
        minzoom: 10,
        filter: [
          'all',
          ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
          ['match', ['get', 'class'], ['secondary', 'tertiary', 'minor'], true, false],
        ],
        layout: {
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': palette.roadMinor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 12, 1.4],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.35, 12, 0.75],
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.roadMajor,
        type: 'line',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'transportation',
        minzoom: 6,
        filter: [
          'all',
          ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
          ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], true, false],
        ],
        layout: {
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': palette.roadMajor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.65, 9, 1.2, 12, 2.2],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 6, 0.4, 9, 0.75, 12, 0.9],
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.boundaryCounty,
        type: 'line',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'boundary',
        minzoom: 7,
        filter: [
          'all',
          ['==', ['typeof', ['get', 'admin_level']], 'number'],
          ['>=', ['get', 'admin_level'], 5],
          ['<=', ['get', 'admin_level'], 6],
          ['!=', ['get', 'maritime'], 1],
          ['!=', ['get', 'disputed'], 1],
          ['!', ['has', 'claimed_by']],
        ],
        paint: {
          'line-color': palette.boundaryCounty,
          'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.55, 11, 1.1],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 7, 0.45, 10, 0.8],
          'line-dasharray': [2, 2],
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.boundaryState,
        type: 'line',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'boundary',
        minzoom: 3,
        filter: [
          'all',
          ['==', ['typeof', ['get', 'admin_level']], 'number'],
          ['>=', ['get', 'admin_level'], 3],
          ['<=', ['get', 'admin_level'], 4],
          ['!=', ['get', 'maritime'], 1],
          ['!=', ['get', 'disputed'], 1],
          ['!', ['has', 'claimed_by']],
        ],
        paint: {
          'line-color': palette.boundaryState,
          'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.7, 6, 1.1, 11, 1.7],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 3, 0.65, 5, 0.88],
          'line-dasharray': [3, 2],
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.boundaryCountry,
        type: 'line',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'boundary',
        filter: [
          'all',
          ['==', ['get', 'admin_level'], 2],
          ['!=', ['get', 'maritime'], 1],
          ['!=', ['get', 'disputed'], 1],
          ['!', ['has', 'claimed_by']],
        ],
        paint: {
          'line-color': palette.boundaryCountry,
          'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.8, 4, 1.2, 10, 2.2],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 0, 0.6, 3, 0.92],
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.boundaryDisputed,
        type: 'line',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'boundary',
        filter: ['all', ['!=', ['get', 'maritime'], 1], ['==', ['get', 'disputed'], 1]],
        paint: {
          'line-color': palette.boundaryCountry,
          'line-width': ['interpolate', ['linear'], ['zoom'], 2, 0.75, 8, 1.4],
          'line-opacity': 0.7,
          'line-dasharray': [1.5, 2],
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.waterName,
        type: 'symbol',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'water_name',
        minzoom: 3,
        filter: ['match', ['geometry-type'], ['MultiPoint', 'Point'], true, false],
        layout: {
          'text-field': ENGLISH_PLACE_NAME_EXPR as never,
          'text-font': [...ARCHIVAL_BASEMAP_FONTS.regular],
          'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10, 8, 12.5],
          'text-letter-spacing': 0.08,
          'text-max-width': 8,
        },
        paint: {
          'text-color': palette.labelWater,
          'text-halo-color': palette.waterHalo,
          'text-halo-width': 1.25,
          'text-halo-blur': 0.4,
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.labelTown,
        type: 'symbol',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'place',
        minzoom: 7,
        filter: ['match', ['get', 'class'], ['town', 'village'], true, false],
        layout: {
          'text-field': ENGLISH_PLACE_NAME_EXPR as never,
          'text-font': [...ARCHIVAL_BASEMAP_FONTS.regular],
          'text-size': ['interpolate', ['linear'], ['zoom'], 7, 10, 11, 12.5],
          'text-max-width': 8,
        },
        paint: {
          'text-color': palette.labelTown,
          'text-halo-color': palette.labelHalo,
          'text-halo-width': 1.25,
          'text-halo-blur': 0.3,
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.labelCity,
        type: 'symbol',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'place',
        minzoom: 4,
        filter: ['==', ['get', 'class'], 'city'],
        layout: {
          'text-field': ENGLISH_PLACE_NAME_EXPR as never,
          'text-font': [...ARCHIVAL_BASEMAP_FONTS.regular],
          'text-size': ['interpolate', ['linear'], ['zoom'], 4, 10.5, 8, 13, 12, 16],
          'text-max-width': 8,
        },
        paint: {
          'text-color': palette.labelCity,
          'text-halo-color': palette.labelHalo,
          'text-halo-width': 1.4,
          'text-halo-blur': 0.3,
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.labelState,
        type: 'symbol',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'place',
        minzoom: 3.5,
        maxzoom: 8.5,
        filter: ['==', ['get', 'class'], 'state'],
        layout: {
          'text-field': ENGLISH_PLACE_NAME_EXPR as never,
          'text-font': [...ARCHIVAL_BASEMAP_FONTS.regular],
          'text-size': ['interpolate', ['linear'], ['zoom'], 3.5, 9.5, 7, 12.5],
          'text-letter-spacing': 0.14,
          'text-transform': 'uppercase',
          'text-max-width': 9,
        },
        paint: {
          'text-color': palette.labelState,
          'text-halo-color': palette.labelHalo,
          'text-halo-width': 1.3,
          'text-halo-blur': 0.3,
        },
      },
      {
        id: ARCHIVAL_BASEMAP_LAYER_IDS.labelCountry,
        type: 'symbol',
        source: OPENFREEMAP_SOURCE_ID,
        'source-layer': 'place',
        maxzoom: 9,
        filter: ['==', ['get', 'class'], 'country'],
        layout: {
          'text-field': ENGLISH_PLACE_NAME_EXPR as never,
          'text-font': [...ARCHIVAL_BASEMAP_FONTS.bold],
          'text-size': ['interpolate', ['linear'], ['zoom'], 1, 9.5, 5, 13.5, 8, 16],
          'text-letter-spacing': 0.08,
          'text-max-width': 7,
        },
        paint: {
          'text-color': palette.labelCountry,
          'text-halo-color': palette.labelHalo,
          'text-halo-width': 1.5,
          'text-halo-blur': 0.3,
        },
      },
    ],
  };
}

export function isArchivalFastStyleActive(map: MapLibreMap): boolean {
  return Boolean(map.getLayer(ARCHIVAL_BASEMAP_LAYER_IDS.water));
}

export function isOpenFreeMapVectorBackdropActive(map: MapLibreMap): boolean {
  if (!isArchivalFastStyleActive(map)) {
    return false;
  }
  if (typeof map.getLayoutProperty !== 'function') {
    return false;
  }
  return map.getLayoutProperty(OFFLINE_BASEMAP_LAYER_IDS.landFill, 'visibility') === 'none';
}

/**
 * Transitions the fast archival style from its frame-1 coarse offline continent backdrop
 * to full OpenMapTiles vector rendering once the first viewport vector tiles have loaded.
 */
export function activateOpenFreeMapVectorBackdrop(map: MapLibreMap, isDark: boolean): void {
  if (!isArchivalFastStyleActive(map)) {
    return;
  }
  const palette = getArchivalBasemapPalette(isDark);
  if (typeof map.setLayoutProperty === 'function') {
    for (const layerId of OFFLINE_FALLBACK_OVERLAY_LAYER_IDS) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, 'visibility', 'none');
      }
    }
  }
  if (typeof map.setPaintProperty === 'function' && map.getLayer(OFFLINE_BASEMAP_LAYER_IDS.background)) {
    map.setPaintProperty(OFFLINE_BASEMAP_LAYER_IDS.background, 'background-color', palette.land);
  }
}

/**
 * Repaints all fast archival OpenFreeMap layers (and offline backdrop layers if visible)
 * for light/dark theme switching without calling `map.setStyle()`.
 */
export function applyArchivalBasemapTheme(map: MapLibreMap, isDark: boolean): void {
  if (typeof map.setPaintProperty !== 'function' || !isArchivalFastStyleActive(map)) {
    return;
  }
  const palette = getArchivalBasemapPalette(isDark);
  const offline = getOfflineBasemapPalette(isDark);
  const vectorActive = isOpenFreeMapVectorBackdropActive(map);

  const paintIfPresent = (
    layerId: string,
    prop: Parameters<MapLibreMap['setPaintProperty']>[1],
    value: Parameters<MapLibreMap['setPaintProperty']>[2]
  ): void => {
    if (map.getLayer(layerId)) {
      map.setPaintProperty(layerId, prop, value);
    }
  };

  paintIfPresent(
    OFFLINE_BASEMAP_LAYER_IDS.background,
    'background-color',
    vectorActive ? palette.land : palette.water
  );
  paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.graticule, 'line-color', offline.graticule);
  paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.graticule, 'line-opacity', offline.graticuleOpacity);
  paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.landFill, 'fill-color', palette.land);
  paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.coastline, 'line-color', offline.coastline);
  paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.coastline, 'line-opacity', offline.coastlineOpacity);
  paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.inlandWaterFill, 'fill-color', palette.water);
  paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.inlandWaterShore, 'line-color', offline.coastline);
  paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.inlandWaterShore, 'line-opacity', offline.coastlineOpacity);

  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.landuseResidential, 'fill-color', palette.residential);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.park, 'fill-color', palette.park);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.landcoverWood, 'fill-color', palette.wood);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.water, 'fill-color', palette.water);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.waterway, 'line-color', palette.waterway);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.roadMinor, 'line-color', palette.roadMinor);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.roadMajor, 'line-color', palette.roadMajor);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.boundaryCounty, 'line-color', palette.boundaryCounty);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.boundaryState, 'line-color', palette.boundaryState);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.boundaryCountry, 'line-color', palette.boundaryCountry);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.boundaryDisputed, 'line-color', palette.boundaryCountry);

  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.waterName, 'text-color', palette.labelWater);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.waterName, 'text-halo-color', palette.waterHalo);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.labelTown, 'text-color', palette.labelTown);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.labelTown, 'text-halo-color', palette.labelHalo);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.labelCity, 'text-color', palette.labelCity);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.labelCity, 'text-halo-color', palette.labelHalo);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.labelState, 'text-color', palette.labelState);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.labelState, 'text-halo-color', palette.labelHalo);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.labelCountry, 'text-color', palette.labelCountry);
  paintIfPresent(ARCHIVAL_BASEMAP_LAYER_IDS.labelCountry, 'text-halo-color', palette.labelHalo);
}

/**
 * Ensures a `<link rel="preconnect" href="https://tiles.openfreemap.org" crossorigin="anonymous">`
 * hint exists in `document.head` so DNS + TLS warm up before vector tiles are requested.
 */
export function ensureOpenFreeMapPreconnect(): void {
  if (typeof document === 'undefined' || !document.head) {
    return;
  }
  const existing = document.head.querySelector(`link[rel="preconnect"][href="${OPENFREEMAP_ORIGIN}"]`);
  if (existing) {
    return;
  }
  const link = document.createElement('link');
  link.rel = 'preconnect';
  link.href = OPENFREEMAP_ORIGIN;
  link.crossOrigin = 'anonymous';
  document.head.append(link);
}
