import type { FeatureCollection } from 'geojson';
import type { GeoJSONSource, Map as MapLibreMap, Source } from 'maplibre-gl';
import {
  ARCHIVAL_BASEMAP_FONTS,
  applyArchivalBasemapTheme,
  ensureOpenFreeMapPreconnect,
  getArchivalBasemapPalette,
  isArchivalFastStyleActive,
} from '../../browser/archivalBasemapStyle.js';
import { PAPER_LAND_LAYER_ID } from '../../browser/ohmStyle.js';
import { getOfflineBasemapPalette, OFFLINE_BASEMAP_LAYER_IDS } from '../../lib/mapOfflineBasemap.js';
import { getResolvedThemeColorTokens } from '../../lib/tokens.js';
import type { MapLibreModule } from './loadMapLibre.js';
import { SOURCE_ID, STOP_LAYER_ID } from './mapOverlayData.js';

let maplibreConfigured = false;
const MODERN_BASEMAP_LAYERS = ['land', 'ohm_landcover_hillshade'];
const pointerBound = new WeakSet<MapLibreMap>();

ensureOpenFreeMapPreconnect();

export function ensureMapLibreConfigured(
  maplibre: Pick<MapLibreModule, 'setMaxParallelImageRequests' | 'setWorkerCount' | 'setWorkerUrl'>,
  workerUrl?: string
): void {
  ensureOpenFreeMapPreconnect();
  if (maplibreConfigured || typeof window === 'undefined') {
    return;
  }
  maplibreConfigured = true;
  if (workerUrl) {
    maplibre.setWorkerUrl(workerUrl);
  }
  const workerCount = Math.min(
    2,
    typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2
  );
  maplibre.setWorkerCount(workerCount);
  maplibre.setMaxParallelImageRequests(16);
}

export function setPeriodBasemap(map: MapLibreMap, isDark = false): void {
  const palette = getResolvedThemeColorTokens(isDark);
  for (const layerId of MODERN_BASEMAP_LAYERS) {
    if (!map.getLayer(layerId)) {
      continue;
    }
    map.setLayoutProperty(layerId, 'visibility', 'none');
  }
  if (map.getLayer(PAPER_LAND_LAYER_ID)) {
    if (typeof map.setPaintProperty === 'function') {
      map.setPaintProperty(PAPER_LAND_LAYER_ID, 'fill-color', palette.land);
    }
    return;
  }
  if (!map.getSource('osm_land')) {
    return;
  }
  const beforeId = map.getLayer('water_areas_ne') ? 'water_areas_ne' : undefined;
  map.addLayer(
    {
      id: PAPER_LAND_LAYER_ID,
      type: 'fill',
      source: 'osm_land',
      'source-layer': 'land',
      paint: { 'fill-color': palette.land },
    },
    beforeId
  );
}

export interface FitPaddingMeasurements {
  readonly viewportWidth: number;
  readonly viewportHeight?: number | undefined;
  readonly toolbarHeight?: number | undefined;
  readonly bottomDockHeight?: number | undefined;
  readonly hasSelectedStop: boolean;
  readonly drawerBottomPx?: number | undefined;
}

export interface FitPadding {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export function computeSafeFitPadding(input: FitPaddingMeasurements): FitPadding {
  const isMobile = input.viewportWidth <= 767;
  const toolbarOffset = isMobile ? 8 : 12;
  const toolbarGap = isMobile ? 12 : 20;
  const measuredTop =
    input.toolbarHeight !== undefined && input.toolbarHeight > 0
      ? Math.ceil(input.toolbarHeight) + toolbarOffset + toolbarGap
      : isMobile
        ? 76
        : 82;

  const defaultBottom = isMobile ? (input.hasSelectedStop ? 210 : 124) : 112;
  const measuredBottom =
    input.bottomDockHeight !== undefined && input.bottomDockHeight > 0
      ? Math.ceil(input.bottomDockHeight) + (isMobile ? 18 : 24)
      : 0;

  let top = measuredTop;
  let bottom = Math.max(defaultBottom, measuredBottom, input.drawerBottomPx ?? 0);
  let left = isMobile ? 48 : 36;
  let right = isMobile ? 56 : input.hasSelectedStop ? 344 : 118;

  if (input.viewportHeight !== undefined && input.viewportHeight > 0) {
    const maxVertical = Math.max(0, input.viewportHeight - 120);
    if (top + bottom > maxVertical) {
      const scale = maxVertical / Math.max(1, top + bottom);
      top = Math.floor(top * scale);
      bottom = Math.floor(bottom * scale);
    }
  }

  if (input.viewportWidth > 0) {
    const maxHorizontal = Math.max(0, input.viewportWidth - 120);
    if (left + right > maxHorizontal) {
      const scale = maxHorizontal / Math.max(1, left + right);
      left = Math.floor(left * scale);
      right = Math.floor(right * scale);
    }
  }

  return { top, right, bottom, left };
}

export function getFitOptions(
  hasSelectedStop: boolean,
  drawerBottomPx?: number,
  measurements?: {
    readonly viewportWidth?: number | undefined;
    readonly viewportHeight?: number | undefined;
    readonly toolbarHeight?: number | undefined;
    readonly bottomDockHeight?: number | undefined;
  }
): {
  padding: { top: number; right: number; bottom: number; left: number };
  duration: number;
  maxZoom: number;
  absolutePadding: boolean;
} {
  const viewportWidth =
    measurements?.viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const viewportHeight =
    measurements?.viewportHeight ?? (typeof window !== 'undefined' ? window.innerHeight : undefined);
  const padding = computeSafeFitPadding({
    viewportWidth,
    viewportHeight,
    toolbarHeight: measurements?.toolbarHeight,
    bottomDockHeight: measurements?.bottomDockHeight,
    hasSelectedStop,
    drawerBottomPx,
  });
  return {
    padding: { top: padding.top, right: padding.right, bottom: padding.bottom, left: padding.left },
    duration: 0,
    maxZoom: 6.5,
    absolutePadding: true,
  };
}

function isCoarseOrMobilePointer(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return Boolean(window.matchMedia?.('(pointer: coarse)').matches) || window.innerWidth <= 767;
}

function resolveClickCoords(
  point: { readonly x: number; readonly y: number } | readonly [number, number]
): readonly [number, number] {
  if ('x' in point) {
    return [point.x, point.y];
  }
  return [point[0], point[1]];
}

function readStopFeatureId(feature: { readonly properties?: unknown } | undefined): string | null {
  const props = feature?.properties as { readonly id?: unknown } | null | undefined;
  return typeof props?.id === 'string' ? props.id : null;
}

function selectNearestStopId(
  map: MapLibreMap,
  hits: ReturnType<MapLibreMap['queryRenderedFeatures']>,
  clickX: number,
  clickY: number
): string | null {
  if (hits.length === 0) {
    return null;
  }
  if (hits.length === 1 || typeof map.project !== 'function') {
    return readStopFeatureId(hits[0]);
  }
  let bestId: string | null = null;
  let bestDistSq = Infinity;
  for (const feature of hits) {
    const id = readStopFeatureId(feature);
    if (id === null) {
      continue;
    }
    const geom = feature.geometry;
    if (geom?.type === 'Point') {
      const [lng, lat] = geom.coordinates;
      if (lng !== undefined && lat !== undefined) {
        const projected = map.project([lng, lat]);
        const dx = projected.x - clickX;
        const dy = projected.y - clickY;
        const distSq = dx * dx + dy * dy;
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestId = id;
        }
      }
    }
  }
  return bestId ?? readStopFeatureId(hits[0]);
}

function bindStopClicks(map: MapLibreMap, onSelect: (id: string | null) => void): void {
  if (pointerBound.has(map)) {
    return;
  }
  pointerBound.add(map);
  const canvas = map.getCanvas();
  map.on('mouseenter', STOP_LAYER_ID, () => {
    canvas.style.cursor = 'pointer';
  });
  map.on('mouseleave', STOP_LAYER_ID, () => {
    canvas.style.cursor = '';
  });
  map.on('click', (event) => {
    if (!map.getLayer(STOP_LAYER_ID)) {
      onSelect(null);
      return;
    }
    const [x, y] = resolveClickCoords(event.point);
    const hitRadius = isCoarseOrMobilePointer() ? 22 : 12;
    const hits = map.queryRenderedFeatures(
      [
        [x - hitRadius, y - hitRadius],
        [x + hitRadius, y + hitRadius],
      ],
      { layers: [STOP_LAYER_ID] }
    );
    onSelect(selectNearestStopId(map, hits, x, y));
  });
}

function resolveStopLabelFonts(map: MapLibreMap): {
  readonly regular: string[];
  readonly bold: string[];
} {
  const glyphs = typeof map.getStyle === 'function' ? map.getStyle()?.glyphs : undefined;
  if (typeof glyphs === 'string' && glyphs.includes('openhistoricalmap.org')) {
    return { regular: ['OpenHistorical'], bold: ['OpenHistorical Bold'] };
  }
  return {
    regular: [...ARCHIVAL_BASEMAP_FONTS.regular],
    bold: [...ARCHIVAL_BASEMAP_FONTS.bold],
  };
}

function addFamilyLayers(map: MapLibreMap, isDark = false): void {
  const palette = getResolvedThemeColorTokens(isDark);
  const offlinePalette = getOfflineBasemapPalette(isDark);
  const archivalPalette = getArchivalBasemapPalette(isDark);
  const hasArchivalFastBasemap = isArchivalFastStyleActive(map);
  const hasOfflineBasemap = Boolean(map.getLayer(OFFLINE_BASEMAP_LAYER_IDS.landFill));
  const labelHaloColor = hasArchivalFastBasemap
    ? archivalPalette.labelHalo
    : hasOfflineBasemap
      ? offlinePalette.land
      : palette.labelHalo;
  const labelHaloWidth = hasOfflineBasemap ? (isDark ? 2.2 : 2.0) : isDark ? 1.6 : 1.4;
  const selectedHaloWidth = hasOfflineBasemap ? 2.2 : 1.8;
  const labelFonts = resolveStopLabelFonts(map);

  map.addLayer({
    id: 'migration-guide',
    type: 'line',
    source: SOURCE_ID,
    filter: ['==', ['get', 'kind'], 'guide'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': palette.route,
      'line-width': 1.2,
      'line-opacity': isDark ? 0.48 : 0.32,
      'line-dasharray': [1.4, 1.2],
    },
  });

  map.addLayer({
    id: 'migration-future',
    type: 'circle',
    source: SOURCE_ID,
    filter: ['==', ['get', 'kind'], 'future'],
    paint: {
      'circle-radius': 3.8,
      'circle-color': palette.futureStop,
      'circle-opacity': 0.78,
      'circle-stroke-width': 1,
      'circle-stroke-color': palette.futureStopStroke,
    },
  });

  map.addLayer({
    id: 'migration-route',
    type: 'line',
    source: SOURCE_ID,
    filter: [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], false],
      ['==', ['get', 'latest'], false],
    ],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': palette.route,
      'line-width': 1.8,
      'line-opacity': isDark ? 0.9 : 0.78,
    },
  });

  map.addLayer({
    id: 'migration-route-latest',
    type: 'line',
    source: SOURCE_ID,
    filter: [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], false],
      ['==', ['get', 'latest'], true],
    ],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': palette.routeLatest,
      'line-width': 2.6,
      'line-opacity': 0.95,
    },
  });

  map.addLayer({
    id: 'migration-route-dash',
    type: 'line',
    source: SOURCE_ID,
    filter: [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], true],
      ['==', ['get', 'latest'], false],
    ],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': palette.route,
      'line-width': 1.8,
      'line-opacity': isDark ? 0.9 : 0.78,
      'line-dasharray': [2, 1.4],
    },
  });

  map.addLayer({
    id: 'migration-route-dash-latest',
    type: 'line',
    source: SOURCE_ID,
    filter: [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], true],
      ['==', ['get', 'latest'], true],
    ],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': palette.routeLatest,
      'line-width': 2.6,
      'line-opacity': 0.95,
      'line-dasharray': [2, 1.4],
    },
  });

  map.addLayer({
    id: 'migration-stop-halo',
    type: 'circle',
    source: SOURCE_ID,
    filter: ['all', ['==', ['get', 'kind'], 'stop'], ['==', ['get', 'selected'], true]],
    paint: {
      'circle-radius': 18,
      'circle-color': palette.haloFill,
      'circle-opacity': 0.55,
      'circle-stroke-width': 2,
      'circle-stroke-color': palette.haloStroke,
    },
  });

  const isCoarse = isCoarseOrMobilePointer();
  map.addLayer({
    id: STOP_LAYER_ID,
    type: 'circle',
    source: SOURCE_ID,
    filter: ['==', ['get', 'kind'], 'stop'],
    paint: {
      'circle-radius': [
        'case',
        ['any', ['boolean', ['feature-state', 'selected'], false], ['==', ['get', 'selected'], true]],
        isCoarse ? 10 : 9,
        isCoarse ? 6 : 5,
      ],
      'circle-color': ['coalesce', ['get', 'color'], palette.stopDefault],
      'circle-stroke-width': isCoarse ? 1.75 : 1.5,
      'circle-stroke-color': palette.stopStroke,
    },
  });

  map.addLayer({
    id: 'migration-labels',
    type: 'symbol',
    source: SOURCE_ID,
    filter: [
      'all',
      ['==', ['get', 'kind'], 'stop'],
      ['==', ['get', 'showLabel'], true],
      ['==', ['get', 'selected'], false],
    ],
    layout: {
      'text-field': ['coalesce', ['get', 'label'], ''],
      'text-font': labelFonts.regular,
      'text-size': 12,
      'text-anchor': ['get', 'labelAnchor'],
      'text-justify': 'auto',
      'text-radial-offset': 0.9,
      'text-max-width': 14,
      'text-allow-overlap': false,
      'text-padding': 4,
      'text-optional': true,
    },
    paint: {
      'text-color': palette.labelColor,
      'text-halo-color': labelHaloColor,
      'text-halo-width': labelHaloWidth,
      'text-halo-blur': 0.25,
    },
  });

  map.addLayer({
    id: 'migration-label-selected',
    type: 'symbol',
    source: SOURCE_ID,
    filter: ['all', ['==', ['get', 'kind'], 'stop'], ['==', ['get', 'selected'], true]],
    layout: {
      'text-field': ['coalesce', ['get', 'label'], ''],
      'text-font': labelFonts.bold,
      'text-size': 12.5,
      'text-anchor': ['get', 'labelAnchor'],
      'text-justify': 'auto',
      'text-radial-offset': 0.9,
      'text-max-width': 14,
      'text-allow-overlap': false,
      'text-ignore-placement': false,
      'text-padding': 4,
    },
    paint: {
      'text-color': palette.labelColor,
      'text-halo-color': labelHaloColor,
      'text-halo-width': selectedHaloWidth,
      'text-halo-blur': 0.25,
    },
  });
}

export function applyMapThemeToLayers(map: MapLibreMap, isDark: boolean): void {
  if (typeof map.setPaintProperty !== 'function') {
    return;
  }
  const palette = getResolvedThemeColorTokens(isDark);
  const offlinePalette = getOfflineBasemapPalette(isDark);
  const paintIfPresent = (
    layerId: string,
    prop: Parameters<MapLibreMap['setPaintProperty']>[1],
    value: Parameters<MapLibreMap['setPaintProperty']>[2]
  ): void => {
    if (map.getLayer(layerId)) {
      map.setPaintProperty(layerId, prop, value);
    }
  };

  const hasArchivalFastBasemap = isArchivalFastStyleActive(map);
  const hasOfflineBasemap = Boolean(map.getLayer(OFFLINE_BASEMAP_LAYER_IDS.landFill));
  if (hasArchivalFastBasemap) {
    applyArchivalBasemapTheme(map, isDark);
  } else if (hasOfflineBasemap) {
    paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.background, 'background-color', offlinePalette.water);
    paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.graticule, 'line-color', offlinePalette.graticule);
    paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.graticule, 'line-opacity', offlinePalette.graticuleOpacity);
    paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.landFill, 'fill-color', offlinePalette.land);
    paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.coastline, 'line-color', offlinePalette.coastline);
    paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.coastline, 'line-opacity', offlinePalette.coastlineOpacity);
    paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.inlandWaterFill, 'fill-color', offlinePalette.water);
    paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.inlandWaterShore, 'line-color', offlinePalette.coastline);
    paintIfPresent(
      OFFLINE_BASEMAP_LAYER_IDS.inlandWaterShore,
      'line-opacity',
      offlinePalette.coastlineOpacity
    );
  } else {
    paintIfPresent(OFFLINE_BASEMAP_LAYER_IDS.background, 'background-color', palette.land);
  }
  paintIfPresent(PAPER_LAND_LAYER_ID, 'fill-color', palette.land);

  if (!hasArchivalFastBasemap) {
    const styleLayers = typeof map.getStyle === 'function' ? (map.getStyle()?.layers ?? []) : [];
    for (const layer of styleLayers) {
      if (layer.type === 'background') {
        if (hasOfflineBasemap && layer.id === OFFLINE_BASEMAP_LAYER_IDS.background) {
          continue;
        }
        paintIfPresent(layer.id, 'background-color', palette.land);
      } else if (
        layer.type === 'fill' &&
        'source-layer' in layer &&
        layer['source-layer'] === 'water_areas'
      ) {
        paintIfPresent(layer.id, 'fill-color', palette.water);
      } else if (
        layer.type === 'line' &&
        'source-layer' in layer &&
        layer['source-layer'] === 'water_lines'
      ) {
        paintIfPresent(layer.id, 'line-color', palette.water);
      } else if (
        layer.type === 'line' &&
        'source-layer' in layer &&
        layer['source-layer'] === 'land_ohm_lines'
      ) {
        paintIfPresent(layer.id, 'line-color', palette.futureStopStroke);
      } else if (!hasOfflineBasemap && layer.type === 'symbol' && 'source-layer' in layer) {
        paintIfPresent(layer.id, 'text-color', palette.labelColor);
        paintIfPresent(layer.id, 'text-halo-color', palette.labelHalo);
      }
    }
  }

  const archivalPalette = getArchivalBasemapPalette(isDark);
  const labelHaloColor = hasArchivalFastBasemap
    ? archivalPalette.labelHalo
    : hasOfflineBasemap
      ? offlinePalette.land
      : palette.labelHalo;
  const labelHaloWidth = hasOfflineBasemap ? (isDark ? 2.2 : 2.0) : isDark ? 1.6 : 1.4;
  const selectedHaloWidth = hasOfflineBasemap ? 2.2 : 1.8;

  paintIfPresent('migration-guide', 'line-color', palette.route);
  paintIfPresent('migration-guide', 'line-opacity', isDark ? 0.48 : 0.32);
  paintIfPresent('migration-future', 'circle-color', palette.futureStop);
  paintIfPresent('migration-future', 'circle-stroke-color', palette.futureStopStroke);
  paintIfPresent('migration-route', 'line-color', palette.route);
  paintIfPresent('migration-route', 'line-opacity', isDark ? 0.9 : 0.78);
  paintIfPresent('migration-route-latest', 'line-color', palette.routeLatest);
  paintIfPresent('migration-route-dash', 'line-color', palette.route);
  paintIfPresent('migration-route-dash', 'line-opacity', isDark ? 0.9 : 0.78);
  paintIfPresent('migration-route-dash-latest', 'line-color', palette.routeLatest);
  paintIfPresent('migration-stop-halo', 'circle-color', palette.haloFill);
  paintIfPresent('migration-stop-halo', 'circle-stroke-color', palette.haloStroke);
  paintIfPresent(STOP_LAYER_ID, 'circle-color', ['coalesce', ['get', 'color'], palette.stopDefault]);
  paintIfPresent(STOP_LAYER_ID, 'circle-stroke-color', palette.stopStroke);
  paintIfPresent('migration-labels', 'text-color', palette.labelColor);
  paintIfPresent('migration-labels', 'text-halo-color', labelHaloColor);
  paintIfPresent('migration-labels', 'text-halo-width', labelHaloWidth);
  paintIfPresent('migration-label-selected', 'text-color', palette.labelColor);
  paintIfPresent('migration-label-selected', 'text-halo-color', labelHaloColor);
  paintIfPresent('migration-label-selected', 'text-halo-width', selectedHaloWidth);
}

function isGeoJsonSource(source: Source | undefined): source is GeoJSONSource {
  return source?.type === 'geojson';
}

export interface FamilyOverlayTransientState {
  readonly prevSelectedStopId: string | null;
  readonly selectedStopId: string | null;
  readonly stepIndex: number;
  readonly latestSegmentIndex: number;
}

/**
 * Applies transient stop selection (`selectedStopId`) and playback stepping (`stepIndex`)
 * directly via MapLibre GPU `setFeatureState` and `setFilter` without rebuilding GeoJSON
 * or invoking `source.setData()`.
 */
export function syncFamilyOverlayTransientState(map: MapLibreMap, state: FamilyOverlayTransientState): void {
  if (!map.getSource(SOURCE_ID)) {
    return;
  }
  const { prevSelectedStopId, selectedStopId, stepIndex, latestSegmentIndex } = state;
  if (typeof map.setFeatureState === 'function') {
    if (prevSelectedStopId && prevSelectedStopId !== selectedStopId) {
      map.setFeatureState({ source: SOURCE_ID, id: prevSelectedStopId }, { selected: false });
    }
    if (selectedStopId) {
      map.setFeatureState({ source: SOURCE_ID, id: selectedStopId }, { selected: true });
    }
  }
  if (typeof map.setFilter !== 'function') {
    return;
  }
  const setLayerFilter = (layerId: string, filter: Parameters<MapLibreMap['setFilter']>[1]): void => {
    if (map.getLayer(layerId)) {
      map.setFilter(layerId, filter);
    }
  };
  const stepping = stepIndex >= 0;
  const selectedMatchId = selectedStopId ?? '__kinloom_none__';

  setLayerFilter(
    'migration-guide',
    stepping ? ['==', ['get', 'kind'], 'route'] : ['==', ['get', 'kind'], 'guide']
  );
  setLayerFilter(
    'migration-future',
    stepping
      ? ['all', ['==', ['get', 'kind'], 'stop'], ['>', ['get', 'stopIndex'], stepIndex]]
      : ['==', ['get', 'kind'], 'future']
  );

  if (stepping) {
    setLayerFilter('migration-route', [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], false],
      ['<=', ['get', 'toStopIndex'], stepIndex],
      ['!=', ['get', 'segIndex'], latestSegmentIndex],
    ]);
    setLayerFilter('migration-route-latest', [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], false],
      ['==', ['get', 'segIndex'], latestSegmentIndex],
    ]);
    setLayerFilter('migration-route-dash', [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], true],
      ['<=', ['get', 'toStopIndex'], stepIndex],
      ['!=', ['get', 'segIndex'], latestSegmentIndex],
    ]);
    setLayerFilter('migration-route-dash-latest', [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], true],
      ['==', ['get', 'segIndex'], latestSegmentIndex],
    ]);
    setLayerFilter(STOP_LAYER_ID, [
      'all',
      ['==', ['get', 'kind'], 'stop'],
      ['<=', ['get', 'stopIndex'], stepIndex],
    ]);
    setLayerFilter('migration-labels', [
      'all',
      ['==', ['get', 'kind'], 'stop'],
      ['<=', ['get', 'stopIndex'], stepIndex],
      ['any', ['==', ['get', 'showLabel'], true], ['==', ['get', 'stopIndex'], stepIndex]],
      ['!=', ['get', 'id'], selectedMatchId],
    ]);
  } else {
    setLayerFilter('migration-route', [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], false],
      ['==', ['get', 'latest'], false],
    ]);
    setLayerFilter('migration-route-latest', [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], false],
      ['==', ['get', 'latest'], true],
    ]);
    setLayerFilter('migration-route-dash', [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], true],
      ['==', ['get', 'latest'], false],
    ]);
    setLayerFilter('migration-route-dash-latest', [
      'all',
      ['==', ['get', 'kind'], 'route'],
      ['==', ['get', 'dashed'], true],
      ['==', ['get', 'latest'], true],
    ]);
    setLayerFilter(STOP_LAYER_ID, ['==', ['get', 'kind'], 'stop']);
    setLayerFilter('migration-labels', [
      'all',
      ['==', ['get', 'kind'], 'stop'],
      ['==', ['get', 'showLabel'], true],
      ['!=', ['get', 'id'], selectedMatchId],
    ]);
  }

  setLayerFilter('migration-stop-halo', [
    'all',
    ['==', ['get', 'kind'], 'stop'],
    ['==', ['get', 'id'], selectedMatchId],
  ]);
  setLayerFilter('migration-label-selected', [
    'all',
    ['==', ['get', 'kind'], 'stop'],
    ['==', ['get', 'id'], selectedMatchId],
  ]);
}

export function syncFamilyOverlay(
  map: MapLibreMap,
  data: FeatureCollection,
  onSelect: (id: string | null) => void,
  isDark = false
): void {
  const source = map.getSource(SOURCE_ID);
  if (isGeoJsonSource(source)) {
    void source.setData(data);
    return;
  }
  map.addSource(SOURCE_ID, { type: 'geojson', data, promoteId: 'id' });
  addFamilyLayers(map, isDark);
  bindStopClicks(map, onSelect);
}
