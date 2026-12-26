/** @vitest-environment jsdom */
import type { Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OFFLINE_BASEMAP_LAYER_IDS } from '../lib/mapOfflineBasemap.js';
import { applyMapThemeToLayers, syncFamilyOverlay } from '../pages/map/mapLibreLayers.js';
import {
  ARCHIVAL_BASEMAP_FONTS,
  ARCHIVAL_BASEMAP_LAYER_IDS,
  ARCHIVAL_BASEMAP_PALETTES,
  activateOpenFreeMapVectorBackdrop,
  applyArchivalBasemapTheme,
  buildFastArchivalStyle,
  ensureOpenFreeMapPreconnect,
  getArchivalBasemapPalette,
  isArchivalFastStyleActive,
  isOpenFreeMapVectorBackdropActive,
  OPENFREEMAP_GLYPHS_URL,
  OPENFREEMAP_ORIGIN,
  OPENFREEMAP_PLANET_URL,
  OPENFREEMAP_SOURCE_ID,
} from './archivalBasemapStyle.js';
import { OHM_STYLE_URL } from './ohmStyle.js';

afterEach(() => {
  document.head.querySelectorAll(`link[rel="preconnect"][href="${OPENFREEMAP_ORIGIN}"]`).forEach((el) => {
    el.remove();
  });
  vi.restoreAllMocks();
});

describe('archivalBasemapStyle', () => {
  it('builds synchronous light and dark OpenFreeMap styles with offline backdrop, US state/county borders, and Noto Sans glyphs', () => {
    const light = buildFastArchivalStyle(false);
    const dark = buildFastArchivalStyle(true);

    expect(light.version).toBe(8);
    expect(light.glyphs).toBe(OPENFREEMAP_GLYPHS_URL);
    expect(light.sources[OPENFREEMAP_SOURCE_ID]).toEqual({
      type: 'vector',
      url: OPENFREEMAP_PLANET_URL,
    });
    expect(light.layers[0]).toMatchObject({
      id: OFFLINE_BASEMAP_LAYER_IDS.background,
      type: 'background',
      paint: { 'background-color': ARCHIVAL_BASEMAP_PALETTES.light.water },
    });
    expect(dark.layers[0]).toMatchObject({
      id: OFFLINE_BASEMAP_LAYER_IDS.background,
      type: 'background',
      paint: { 'background-color': ARCHIVAL_BASEMAP_PALETTES.dark.water },
    });

    const stateBorder = light.layers.find((l) => l.id === ARCHIVAL_BASEMAP_LAYER_IDS.boundaryState);
    const countyBorder = light.layers.find((l) => l.id === ARCHIVAL_BASEMAP_LAYER_IDS.boundaryCounty);
    const countryLabel = light.layers.find((l) => l.id === ARCHIVAL_BASEMAP_LAYER_IDS.labelCountry);
    const stateLabel = light.layers.find((l) => l.id === ARCHIVAL_BASEMAP_LAYER_IDS.labelState);
    const cityLabel = light.layers.find((l) => l.id === ARCHIVAL_BASEMAP_LAYER_IDS.labelCity);
    expect(stateBorder?.minzoom).toBe(3);
    expect(countyBorder?.minzoom).toBe(7);
    expect(countryLabel?.type === 'symbol' ? countryLabel.layout?.['text-font'] : null).toEqual([
      ...ARCHIVAL_BASEMAP_FONTS.bold,
    ]);
    expect(stateLabel?.type === 'symbol' ? stateLabel.layout?.['text-font'] : null).toEqual([
      ...ARCHIVAL_BASEMAP_FONTS.regular,
    ]);
    expect(cityLabel?.type === 'symbol' ? cityLabel.layout?.['text-font'] : null).toEqual([
      ...ARCHIVAL_BASEMAP_FONTS.regular,
    ]);

    expect(getArchivalBasemapPalette(false).land).toBe('#F5EFE2');
    expect(getArchivalBasemapPalette(true).land).toBe('#23201C');
    expect(getArchivalBasemapPalette(true).water).toBe('#131F2B');
  });

  it('transitions from offline backdrop to OpenMapTiles vector land and repaints all archival layers without setStyle', () => {
    const style = buildFastArchivalStyle(false);
    const layerIds = new Set(style.layers.map((l) => l.id));
    const layoutProps = new Map<string, Map<string, unknown>>();
    const painted: Array<[string, string, unknown]> = [];

    const fakeMap = {
      getLayer: (id: string) => (layerIds.has(id) ? { id } : undefined),
      getLayoutProperty: (id: string, prop: string) => layoutProps.get(id)?.get(prop),
      setLayoutProperty: (id: string, prop: string, val: unknown) => {
        const inner = layoutProps.get(id) ?? new Map<string, unknown>();
        inner.set(prop, val);
        layoutProps.set(id, inner);
      },
      setPaintProperty: (id: string, prop: string, val: unknown) => {
        painted.push([id, prop, val]);
      },
      getStyle: () => style,
    } as unknown as MapLibreMap;

    expect(isArchivalFastStyleActive(fakeMap)).toBe(true);
    expect(isOpenFreeMapVectorBackdropActive(fakeMap)).toBe(false);

    // Before vector tiles finish loading, background stays water color
    applyMapThemeToLayers(fakeMap, true);
    expect(painted).toContainEqual([
      OFFLINE_BASEMAP_LAYER_IDS.background,
      'background-color',
      ARCHIVAL_BASEMAP_PALETTES.dark.water,
    ]);
    expect(painted).toContainEqual([
      ARCHIVAL_BASEMAP_LAYER_IDS.boundaryState,
      'line-color',
      ARCHIVAL_BASEMAP_PALETTES.dark.boundaryState,
    ]);

    // Once vector tiles load, offline polygons hide and background switches to land color
    activateOpenFreeMapVectorBackdrop(fakeMap, true);
    expect(isOpenFreeMapVectorBackdropActive(fakeMap)).toBe(true);
    expect(layoutProps.get(OFFLINE_BASEMAP_LAYER_IDS.landFill)?.get('visibility')).toBe('none');
    expect(painted).toContainEqual([
      OFFLINE_BASEMAP_LAYER_IDS.background,
      'background-color',
      ARCHIVAL_BASEMAP_PALETTES.dark.land,
    ]);

    // Toggling back to light repaints background to light land color and labels to light palette
    applyMapThemeToLayers(fakeMap, false);
    expect(painted).toContainEqual([
      OFFLINE_BASEMAP_LAYER_IDS.background,
      'background-color',
      ARCHIVAL_BASEMAP_PALETTES.light.land,
    ]);
    expect(painted).toContainEqual([
      ARCHIVAL_BASEMAP_LAYER_IDS.labelCity,
      'text-color',
      ARCHIVAL_BASEMAP_PALETTES.light.labelCity,
    ]);

    // Defensive no-ops on non-archival or partial map stubs
    const emptyStub = { getLayer: () => undefined } as unknown as MapLibreMap;
    expect(isArchivalFastStyleActive(emptyStub)).toBe(false);
    expect(isOpenFreeMapVectorBackdropActive(emptyStub)).toBe(false);
    activateOpenFreeMapVectorBackdrop(emptyStub, false);
    applyArchivalBasemapTheme(emptyStub, false);

    const noLayoutGetterStub = {
      getLayer: (id: string) => (id === ARCHIVAL_BASEMAP_LAYER_IDS.water ? { id } : undefined),
    } as unknown as MapLibreMap;
    expect(isOpenFreeMapVectorBackdropActive(noLayoutGetterStub)).toBe(false);
    activateOpenFreeMapVectorBackdrop(noLayoutGetterStub, false);
    applyArchivalBasemapTheme(noLayoutGetterStub, false);
  });

  it('uses Noto Sans stop label fonts on OpenFreeMap and OpenHistorical fonts on OHM styles', () => {
    const collectStopLabelFonts = (glyphs: string): { regular: unknown; bold: unknown } => {
      const addedLayers: Array<{ id: string; layout?: Record<string, unknown> }> = [];
      const canvas = document.createElement('canvas');
      const fakeMap = {
        getSource: () => undefined,
        addSource: () => {},
        getLayer: (id: string) =>
          id === ARCHIVAL_BASEMAP_LAYER_IDS.water && !glyphs.includes('openhistoricalmap.org')
            ? { id }
            : undefined,
        addLayer: (layer: { id: string; layout?: Record<string, unknown> }) => {
          addedLayers.push(layer);
        },
        getStyle: () => ({ glyphs }),
        getCanvas: () => canvas,
        on: () => {},
      } as unknown as MapLibreMap;

      syncFamilyOverlay(fakeMap, { type: 'FeatureCollection', features: [] }, () => {}, false);
      return {
        regular: addedLayers.find((l) => l.id === 'migration-labels')?.layout?.['text-font'],
        bold: addedLayers.find((l) => l.id === 'migration-label-selected')?.layout?.['text-font'],
      };
    };

    expect(collectStopLabelFonts(OPENFREEMAP_GLYPHS_URL)).toEqual({
      regular: ['Noto Sans Regular'],
      bold: ['Noto Sans Bold'],
    });
    expect(
      collectStopLabelFonts(`${new URL(OHM_STYLE_URL).origin}/map-styles/fonts/{fontstack}/{range}.pbf`)
    ).toEqual({
      regular: ['OpenHistorical'],
      bold: ['OpenHistorical Bold'],
    });
  });

  it('injects the OpenFreeMap preconnect link idempotently into document.head', () => {
    ensureOpenFreeMapPreconnect();
    ensureOpenFreeMapPreconnect();
    const links = document.head.querySelectorAll<HTMLLinkElement>(
      `link[rel="preconnect"][href="${OPENFREEMAP_ORIGIN}"]`
    );
    expect(links).toHaveLength(1);
    expect(links[0]?.crossOrigin).toBe('anonymous');
  });
});
