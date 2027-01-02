/** @vitest-environment jsdom */
import type { ArchiveBundle, ArchiveDataSource, KinloomSiteConfig, MigrationStop } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type React from 'react';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { FakeMap, mapInstances } = vi.hoisted(() => {
  const mapInstances: Array<{
    emit: (event: string, payload?: unknown) => void;
    panByCalls: Array<{ offset: [number, number]; options?: { duration?: number } | undefined }>;
    fitBoundsCalls: number;
    resizeCalls: number;
    getCanvas: () => HTMLCanvasElement;
  }> = [];
  class FakeMap {
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    private sources = new Map<string, { data: unknown; setData: (d: unknown) => void }>();
    private layers = new Map<string, unknown>();
    private canvas = document.createElement('canvas');
    private container: HTMLElement;
    private zoom = 4;
    panByCalls: Array<{ offset: [number, number]; options?: { duration?: number } | undefined }> = [];
    fitBoundsCalls = 0;
    resizeCalls = 0;

    constructor(opts: { container: HTMLElement }) {
      this.container = opts.container;
      this.canvas.className = 'maplibregl-canvas';
      this.canvas.tabIndex = 0;
      this.container.append(this.canvas);
      mapInstances.push(this);
      queueMicrotask(() => {
        this.emit('load');
        this.emit('style.load');
      });
    }

    emit(event: string, payload?: unknown): void {
      for (const fn of this.listeners.get(event) ?? []) {
        fn(payload);
      }
    }

    on(
      event: string,
      layerOrFn: string | ((...args: unknown[]) => void),
      maybeFn?: (...args: unknown[]) => void
    ): void {
      const fn = typeof layerOrFn === 'function' ? layerOrFn : maybeFn;
      if (!fn) {
        return;
      }
      const list = this.listeners.get(event) ?? [];
      list.push(fn);
      this.listeners.set(event, list);
    }

    off(event: string, fn: (...args: unknown[]) => void): void {
      const list = this.listeners.get(event) ?? [];
      this.listeners.set(
        event,
        list.filter((f) => f !== fn)
      );
    }

    once(event: string, fn: (...args: unknown[]) => void): void {
      const wrapped = (...args: unknown[]): void => {
        this.off(event, wrapped);
        fn(...args);
      };
      this.on(event, wrapped);
    }

    addControl(): void {
      const existing = this.container.querySelector('.maplibregl-ctrl-attrib');
      if (!existing) {
        const details = document.createElement('details');
        details.className =
          'maplibregl-ctrl maplibregl-ctrl-attrib maplibregl-compact maplibregl-compact-show';
        details.setAttribute('open', '');
        this.container.append(details);
      }
    }
    removeControl(): void {
      this.container.querySelector('.maplibregl-ctrl-attrib')?.remove();
    }
    setStyle(): void {
      queueMicrotask(() => {
        this.emit('style.load');
      });
    }
    isStyleLoaded(): boolean {
      return true;
    }
    getSource(id: string): unknown {
      return this.sources.get(id);
    }
    addSource(id: string, spec: { data?: unknown }): void {
      const rec = {
        data: spec.data,
        setData: (next: unknown) => {
          rec.data = next;
        },
      };
      this.sources.set(id, rec);
    }
    getLayer(id: string): unknown {
      return this.layers.get(id);
    }
    addLayer(spec: { id: string }): void {
      this.layers.set(spec.id, spec);
    }
    setLayoutProperty(): void {}
    setPaintProperty(): void {}
    getStyle(): { layers: Array<{ id: string; type: string }> } {
      return { layers: [] };
    }
    fitBounds(): void {
      this.fitBoundsCalls += 1;
      this.emit('moveend');
    }
    flyTo(): void {
      this.emit('moveend');
    }
    easeTo(): void {
      this.emit('moveend');
    }
    zoomIn(): void {
      this.zoom += 1;
    }
    zoomOut(): void {
      this.zoom -= 1;
    }
    panBy(offset: [number, number], options?: { duration?: number }): void {
      this.panByCalls.push({ offset, options });
      this.emit('moveend');
    }
    getZoom(): number {
      return this.zoom;
    }
    project(): { x: number; y: number } {
      return { x: 240, y: 200 };
    }
    getCanvas(): HTMLCanvasElement {
      return this.canvas;
    }
    getContainer(): HTMLElement {
      return this.container;
    }
    queryRenderedFeatures(): Array<{ properties: { id: string } }> {
      return [{ properties: { id: 'stop-1' } }];
    }
    resize(): void {
      this.resizeCalls += 1;
    }
    remove(): void {}
  }
  return { FakeMap, mapInstances };
});

vi.mock('maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url', () => ({
  default: 'mock-maplibre-worker.js',
}));

vi.mock('maplibre-gl', () => ({
  Map: FakeMap,
  AttributionControl: class {},
  setWorkerUrl: vi.fn(),
  setWorkerCount: vi.fn(),
  setMaxParallelImageRequests: vi.fn(),
}));

vi.mock('@openhistoricalmap/maplibre-gl-dates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@openhistoricalmap/maplibre-gl-dates')>();
  return {
    ...actual,
    filterByDate: vi.fn(),
  };
});

import {
  DEFAULT_OHM_STYLE_TIMEOUT_MS,
  loadArchivalOhmStyle,
  OHM_STYLE_URL,
  OVERVIEW_REFERENCE_YEAR,
  resetCachedOhmStyle,
} from '../../browser/ohmStyle.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import { OFFLINE_BASEMAP_LAYER_IDS } from '../../lib/mapOfflineBasemap.js';
import { KINLOOM_COLOR_TOKENS, KINLOOM_DARK_COLOR_TOKENS } from '../../lib/tokens.js';
import { MapPage } from '../MapPage.js';
import * as mapPlaybackBarModule from './MapPlaybackBar.js';
import { MapEmptyCanvasOverlay, MapErrorShell, MapLoadingShell } from './MapStatusShells.js';
import { OPTICAL_PLAY_ICON_PATH } from './MapStopDrawerAndDock.js';
import { MapStopPopoverCard } from './MapStopPopoverCard.js';
import { MapToolbar } from './MapToolbar.js';
import { applyMapThemeToLayers, computeSafeFitPadding, syncFamilyOverlay } from './mapLibreLayers.js';
import {
  buildFamilyOverlay,
  buildMapSearchParams,
  parseMapSearchParams,
  routeArc,
  STOP_LAYER_ID,
} from './mapOverlayData.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Migration Map',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_MAP_TEST',
  },
  migrationEras: [
    { id: 'seaboard', label: 'Eastern Seaboard', minLng: -78, maxLng: -68 },
    { id: 'midwest', label: 'Great Lakes & Midwest', minLng: -92, maxLng: -80 },
  ],
});

const { bundle: SAMPLE_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  places: [
    {
      id: 'pl_ny',
      slug: 'albany-ny',
      name: 'Albany',
      full_name: 'Albany, Albany County, New York, USA',
      place_type: 'town',
      parent_id: null,
      lat: 42.65,
      lng: -73.75,
    },
    {
      id: 'pl_hud',
      slug: 'hudsonville',
      name: 'Hudsonville',
      full_name: 'Hudsonville, Ottawa County, Michigan, USA',
      place_type: 'town',
      parent_id: null,
      lat: 42.87,
      lng: -85.86,
    },
    {
      id: 'pl_gr',
      slug: 'grand-rapids',
      name: 'Grand Rapids',
      full_name: 'Grand Rapids, Kent County, Michigan, USA',
      place_type: 'town',
      parent_id: null,
      lat: 42.96,
      lng: -85.67,
    },
  ],
  sources: [
    {
      id: 'src_1',
      citation: '1880 US Federal Census',
      source_type: 'census',
      has_primary_source: true,
    },
  ],
  people: [
    {
      id: 'per_henry',
      slug: 'henry-alder',
      full_name: 'Henry Alder',
      given_name: 'Henry',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1845-04-10',
      death_edtf: '1920-08-12',
      portrait_url: null,
    },
    {
      id: 'per_clara',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1850-05-01',
      death_edtf: '1928-02-14',
      portrait_url: null,
    },
  ],
  events: [
    {
      id: 'evt_birth',
      title: "Henry's birth at St. Andrew's Parish",
      summary: 'Born in Albany, New York.',
      event_kind: 'point_event',
      scope: 'family',
      edtf_date: '1845-04-10',
      place_id: 'pl_ny',
      participants: [{ person_id: 'per_henry', role: 'principal' }],
      sources: [{ source_id: 'src_1', confidence: 'high' }],
    },
    {
      id: 'evt_move',
      title: 'Settlement in Hudsonville',
      summary: 'Moved west to Ottawa County.',
      event_kind: 'residence_anchor',
      scope: 'family',
      edtf_date: '1880-06-01',
      place_id: 'pl_hud',
      participants: [
        { person_id: 'per_henry', role: 'head' },
        { person_id: 'per_clara', role: 'spouse' },
      ],
      sources: [{ source_id: 'src_1', confidence: 'high' }],
    },
    {
      id: 'evt_gr',
      title: 'Later years in Grand Rapids',
      summary: 'Resided in Grand Rapids.',
      event_kind: 'residence_anchor',
      scope: 'family',
      edtf_date: '1910-05-15',
      place_id: 'pl_gr',
      participants: [
        { person_id: 'per_henry', role: 'head' },
        { person_id: 'per_clara', role: 'spouse' },
      ],
      sources: [{ source_id: 'src_1', confidence: 'high' }],
    },
  ],
  kinship: [],
});

const cleanups: Array<() => void> = [];

function mountEl(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return container;
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    if (typeof window.requestAnimationFrame === 'function') {
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => resolve());
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

const MapHistoryHarness: React.FC = () => {
  const loc = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="map-url">{`${loc.pathname}${loc.search}`}</output>
      <button
        type="button"
        data-testid="map-history-back"
        onClick={() => {
          navigate(-1);
        }}
      >
        Back
      </button>
    </>
  );
};

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  mapInstances.length = 0;
  vi.restoreAllMocks();
});

describe('MapPage behavioral migration journey flows, URL sync, optical Play icon, and off-axis scrubbing', () => {
  it('verifies optical +16.67% Play triangle geometry, overlay memoization, Stop 1 eastern label anchor, and offline label halos', () => {
    // Optical Play path: M8 5L20 12L8 19Z inside 24x24 viewBox -> centroid X = (8 + 8 + 20) / 3 = 12.0
    const coords = [...OPTICAL_PLAY_ICON_PATH.matchAll(/(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)/g)].map((m) => [
      Number(m[1]),
      Number(m[2]),
    ]);
    expect(coords).toEqual([
      [8, 5],
      [20, 12],
      [8, 19],
    ]);
    const centroidX = coords.reduce((sum, pt) => sum + (pt[0] ?? 0), 0) / coords.length;
    expect(centroidX).toBe(12);

    const placeEast = SAMPLE_BUNDLE.places[0]!;
    const placeWest = SAMPLE_BUNDLE.places[1]!;
    expect(routeArc(placeEast, placeWest)).toBe(routeArc(placeEast, placeWest));

    const stops: MigrationStop[] = [
      {
        id: 'stop_1',
        eventId: 'evt_birth',
        year: 1845,
        displayDate: '1845',
        title: 'Birth',
        place: placeEast,
        lineageStage: 'seaboard',
        personNames: ['Henry Alder'],
        personSlugs: ['henry-alder'],
      },
      {
        id: 'stop_2',
        eventId: 'evt_move',
        year: 1880,
        displayDate: '1880',
        title: 'Move',
        place: placeWest,
        lineageStage: 'midwest',
        personNames: ['Henry Alder'],
        personSlugs: ['henry-alder'],
      },
    ];
    const stageColors = new Map([
      ['seaboard', '#1B2A41'],
      ['midwest', '#7A4612'],
    ]);
    const visibleOne = [stops[0]!];
    const emptySegments: never[] = [];
    const stepOneOverlay = buildFamilyOverlay({
      stops,
      visibleStops: visibleOne,
      segments: emptySegments,
      allSegments: emptySegments,
      stepIndex: 0,
      selectedStopId: 'stop_1',
      personFilter: 'all',
      stageColors,
    });
    // Memoized call with identical references returns same FeatureCollection object
    expect(
      buildFamilyOverlay({
        stops,
        visibleStops: visibleOne,
        segments: emptySegments,
        allSegments: emptySegments,
        stepIndex: 0,
        selectedStopId: 'stop_1',
        personFilter: 'all',
        stageColors,
      })
    ).toBe(stepOneOverlay);

    const stopFeature = stepOneOverlay.features.find(
      (f) => (f.properties as { id?: string } | null)?.id === 'stop_1'
    );
    expect((stopFeature?.properties as { labelAnchor?: string } | null)?.labelAnchor).toBe('right');

    // Offline basemap label halo uses offline land color & 2.0/2.2 width
    const addedLayers: Array<{ id?: string; paint?: Record<string, unknown> }> = [];
    const painted: Array<[string, string, unknown]> = [];
    const offlineMapStub = {
      getSource: () => undefined,
      addSource: () => {},
      addLayer: (spec: { id?: string; paint?: Record<string, unknown> }) => {
        addedLayers.push(spec);
      },
      getLayer: (id: string) =>
        id === OFFLINE_BASEMAP_LAYER_IDS.landFill || id === 'migration-labels' ? { id } : undefined,
      getStyle: () => ({ layers: [{ id: OFFLINE_BASEMAP_LAYER_IDS.background, type: 'background' }] }),
      getCanvas: () => ({ style: { cursor: '' } }),
      on: () => {},
      setPaintProperty: (id: string, prop: string, val: unknown) => {
        painted.push([id, prop, val]);
      },
    } as unknown as MapLibreMap;

    syncFamilyOverlay(offlineMapStub, stepOneOverlay, () => {}, false);
    const offlineLabels = addedLayers.find((l) => l.id === 'migration-labels');
    expect(offlineLabels?.paint?.['text-halo-width']).toBe(2);
    applyMapThemeToLayers(offlineMapStub, true);
    expect(painted).toContainEqual(['migration-labels', 'text-halo-width', 2.2]);

    // Map URL helpers
    expect(
      parseMapSearchParams(
        new URLSearchParams('?person=henry-alder&era=seaboard&stop=stop_1&year=1845&mode=chronological')
      )
    ).toEqual({
      person: 'henry-alder',
      era: 'seaboard',
      stop: 'stop_1',
      year: 1845,
      mode: 'chronological',
      place: null,
    });
    expect(
      buildMapSearchParams({
        personSlugOrId: 'all',
        eraId: 'all',
        stopId: null,
        year: null,
        mode: 'per-person',
      }).toString()
    ).toBe('');
  });

  it('renders MapPage, syncs URL params & Back navigation, scrubs off-axis with pointer capture, and formats DMS + curly prose', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ version: 8, sources: {}, layers: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const container = mountEl(
      <MemoryRouter initialEntries={['/map?era=seaboard']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <MapHistoryHarness />
          <MapPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    // Deep link ?era=seaboard selects seaboard stage and opens first stop with curly apostrophes + DMS coords
    const stageSelect = container.querySelector<HTMLSelectElement>('[data-map-stage-label="true"] select');
    expect(stageSelect?.value).toBe('seaboard');
    expect(container.textContent).toContain('Henry’s birth at St. Andrew’s Parish');
    expect(container.textContent).toContain(`42°39'00"N, 73°45'00"W`);

    // Reset to all stages -> URL returns cleanly to /map
    if (stageSelect) {
      setSelectValue(stageSelect, 'all');
      await flushUi();
    }
    expect(container.querySelector('[data-testid="map-url"]')?.textContent).toBe('/map');

    // Toggle route mode -> updates ?mode=chronological and Back returns to /map
    const chronoBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Chronological'
    );
    expect(chronoBtn).toBeDefined();
    act(() => {
      chronoBtn?.click();
    });
    await flushUi();
    expect(container.querySelector('[data-testid="map-url"]')?.textContent).toBe('/map?mode=chronological');

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="map-history-back"]')?.click();
    });
    await flushUi();
    expect(container.querySelector('[data-testid="map-url"]')?.textContent).toBe('/map');

    // Filter by person select -> serializes slug into ?person=henry-alder
    const personSelect = container.querySelector<HTMLSelectElement>('[data-map-trace-label="true"] select');
    expect(personSelect).not.toBeNull();
    if (personSelect) {
      setSelectValue(personSelect, 'per_henry');
      await flushUi();
      expect(container.querySelector('[data-testid="map-url"]')?.textContent).toContain('person=henry-alder');
      setSelectValue(personSelect, 'all');
      await flushUi();
      expect(personSelect.value).toBe('all');
    }

    // Off-axis pointer-capture scrubbing on range input (clientY drifts -250px vertically without dropping!)
    const slider = container.querySelector<HTMLInputElement>(
      'input[aria-label="Scrub migration timeline stop"]'
    );
    expect(slider).not.toBeNull();
    if (slider) {
      vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
        left: 100,
        top: 500,
        width: 200,
        height: 36,
        right: 300,
        bottom: 536,
        x: 100,
        y: 500,
        toJSON: () => ({}),
      });
      const captureSpy = vi.fn();
      const releaseSpy = vi.fn();
      slider.setPointerCapture = captureSpy;
      slider.releasePointerCapture = releaseSpy;
      slider.hasPointerCapture = () => true;

      act(() => {
        slider.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, pointerId: 7, clientX: 110, clientY: 518 })
        );
      });
      await flushUi();
      expect(captureSpy).toHaveBeenCalledWith(7);
      expect(container.querySelector('[data-testid="map-url"]')?.textContent).toContain('year=1845');

      // Off-axis vertical finger drift to clientY = 120 while moving horizontally to right end (clientX = 295)
      act(() => {
        slider.dispatchEvent(
          new PointerEvent('pointermove', { bubbles: true, pointerId: 7, clientX: 295, clientY: 120 })
        );
      });
      await flushUi();
      expect(container.querySelector('[data-testid="map-url"]')?.textContent).toContain('year=1880');

      act(() => {
        slider.dispatchEvent(
          new PointerEvent('pointerup', { bubbles: true, pointerId: 7, clientX: 295, clientY: 120 })
        );
      });
      expect(releaseSpy).toHaveBeenCalledWith(7);
    }

    // Play route, step next/prev, pause, zoom, and map click
    const playBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /play route/i.test(b.textContent || '')
    );
    expect(playBtn?.querySelector('svg path')?.getAttribute('d')).toBe(OPTICAL_PLAY_ICON_PATH);
    if (playBtn) {
      act(() => {
        playBtn.click();
      });
      await flushUi();
    }
    const pauseBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      /pause/i.test(b.textContent || '')
    );
    if (pauseBtn) {
      act(() => {
        pauseBtn.click();
      });
      await flushUi();
    }

    for (const pattern of [/next/i, /prev/i, /all \(\d+\)/i, /zoom in/i, /zoom out/i, /fit|reset/i]) {
      const btn = Array.from(container.querySelectorAll('button')).find((b) =>
        pattern.test(b.getAttribute('aria-label') || b.textContent || '')
      );
      if (btn) {
        act(() => {
          btn.click();
        });
        await flushUi();
      }
    }

    const map = mapInstances.at(-1);
    if (map) {
      act(() => {
        map.emit('click', { point: { x: 100, y: 100 } });
      });
      await flushUi();
    }

    // Also verify deep-link ?year=1880 mount selects nearest stop & year
    const yearDeepLink = mountEl(
      <MemoryRouter initialEntries={['/map?year=1885']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <MapPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    expect(yearDeepLink.textContent).toContain('Hudsonville');
  });

  it('shows offline basemap note when historical style fails and renders error state when archive fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));

    const failingDs: ArchiveDataSource = {
      loadArchive: async () => {
        throw new Error('Archive fetch failed');
      },
      loadReadings: async () => ({ version: 1, event_page_map: {}, documents: {} }),
      loadMediaChecklist: async () => [],
      getSession: async () => ({
        session: { authenticated: false, principal_kind: 'anonymous' },
        capabilities: {
          canEdit: false,
          canUploadMedia: false,
          hasRevisionHistory: false,
          hasTalk: false,
          canManageSite: false,
        },
      }),
    };

    const errContainer = mountEl(
      <MemoryRouter initialEntries={['/map']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} dataSource={failingDs}>
          <MapPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();
    expect(errContainer.textContent).toContain('Unable to load migration map');
  });

  it('collapses desktop stage chips into a compact All Stages select matching All People and renders segmented route-mode controls', async () => {
    const onSelectEraId = vi.fn();
    const onSetRouteMode = vi.fn();
    const onSelectPersonId = vi.fn();

    const eras = [
      { id: 'era_1', label: 'British Isles Origins', description: '', color: '#3B4D61' },
      { id: 'era_2', label: 'Colonial Seaboard', description: '', color: '#1B2A41' },
      { id: 'era_3', label: 'Appalachian Frontier', description: '', color: '#2F5245' },
      { id: 'era_4', label: 'Illinois Prairie & Midwest', description: '', color: '#7A4612' },
      { id: 'era_5', label: 'Pacific & Western Crossing', description: '', color: '#5B3A5E' },
    ];
    const counts = new Map([
      ['era_1', 4],
      ['era_2', 12],
      ['era_3', 20],
      ['era_4', 22],
      ['era_5', 11],
    ]);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    cleanups.push(() => {
      act(() => {
        root.unmount();
      });
      host.remove();
    });

    const stageColorMap = new Map(eras.map((era) => [era.id, era.color]));

    act(() => {
      root.render(
        <MapToolbar
          selectablePeople={SAMPLE_BUNDLE.people}
          selectedPersonId="all"
          selectedEraId="all"
          routeMode="per-person"
          allStopsCount={69}
          migrationEras={eras}
          eraStopCounts={counts}
          stageColorMap={stageColorMap}
          onSelectPersonId={onSelectPersonId}
          onSelectEraId={onSelectEraId}
          onSetRouteMode={onSetRouteMode}
        />
      );
    });
    await flushUi();

    expect(host.querySelector('fieldset[aria-label="Filter migration map by era"]')).toBeNull();
    expect(host.querySelector('button[aria-haspopup="menu"]')).toBeNull();

    const stageSelect = host.querySelector<HTMLSelectElement>('[data-map-stage-label="true"] select');
    expect(stageSelect).not.toBeNull();
    expect([...(stageSelect?.options ?? [])].map((o) => o.textContent)).toEqual([
      'All Stages (69)',
      'British Isles Origins (4)',
      'Colonial Seaboard (12)',
      'Appalachian Frontier (20)',
      'Illinois Prairie & Midwest (22)',
      'Pacific & Western Crossing (11)',
    ]);
    if (stageSelect) {
      setSelectValue(stageSelect, 'era_5');
    }
    expect(onSelectEraId).toHaveBeenCalledWith('era_5');

    const modeButtons = [
      ...host.querySelectorAll<HTMLButtonElement>('fieldset[aria-label="Full lineage route mode"] button'),
    ];
    expect(modeButtons.map((b) => [b.textContent?.trim(), b.getAttribute('aria-pressed')])).toEqual([
      ['By person', 'true'],
      ['Chronological', 'false'],
    ]);
    act(() => {
      modeButtons[1]?.click();
    });
    expect(onSetRouteMode).toHaveBeenCalledWith('chronological');

    const filtersTrigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label^="Map filters and eras"]'
    );
    expect(filtersTrigger).not.toBeNull();
    expect(filtersTrigger?.getAttribute('aria-expanded')).toBe('false');
    act(() => {
      filtersTrigger?.click();
    });
    await flushUi();
    expect(filtersTrigger?.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-filters-open="true"]')).not.toBeNull();

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flushUi();
    expect(filtersTrigger?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      filtersTrigger?.click();
    });
    await flushUi();
    act(() => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    await flushUi();
    expect(filtersTrigger?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      filtersTrigger?.click();
    });
    await flushUi();
    const doneBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Done'
    );
    act(() => {
      doneBtn?.click();
    });
    await flushUi();
    expect(filtersTrigger?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      root.render(
        <MapToolbar
          selectablePeople={SAMPLE_BUNDLE.people}
          selectedPersonId="per_henry"
          selectedEraId="era_2"
          routeMode="per-person"
          allStopsCount={69}
          migrationEras={eras}
          eraStopCounts={counts}
          stageColorMap={stageColorMap}
          onSelectPersonId={onSelectPersonId}
          onSelectEraId={onSelectEraId}
          onSetRouteMode={onSetRouteMode}
        />
      );
    });
    await flushUi();
    expect(host.querySelector('[data-active-count="2"]')).not.toBeNull();
    const clearPersonBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Show all people"]');
    act(() => {
      clearPersonBtn?.click();
    });
    expect(onSelectPersonId).toHaveBeenCalledWith('all');

    const clearFiltersBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Clear filters'
    );
    act(() => {
      clearFiltersBtn?.click();
    });
    expect(onSelectEraId).toHaveBeenCalledWith('all');
  });

  it('mounts dark-mode offline archival basemap immediately without waiting on OHM fetch', async () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    try {
      const container = mountEl(
        <MemoryRouter initialEntries={['/map']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
            <MapPage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await flushUi();
      expect(mapInstances.length).toBeGreaterThanOrEqual(1);
      expect(container.querySelector('[data-map-stage-label="true"] select')).not.toBeNull();
    } finally {
      document.documentElement.removeAttribute('data-theme');
    }
  });
});

describe('MapPage affordance honesty and zoom control accessibility', () => {
  it('omits non-draggable drawer handle when a stop is selected, marks coordinates translate=no, and exposes pan and zoom/fit controls', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ version: 8, sources: {}, layers: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const container = mountEl(
      <MemoryRouter initialEntries={['/map?era=seaboard']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <MapPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    expect(container.querySelector('[aria-label="Selected stop details"]')).not.toBeNull();
    expect(container.querySelectorAll('[class*="map-drawer-handle"]')).toHaveLength(0);

    const coordsEl = container.querySelector('[class*="map-stop-coords"]');
    expect(coordsEl?.getAttribute('translate')).toBe('no');

    const zoomGroup = container.querySelector('[role="group"][aria-label="Map zoom controls"]');
    expect(zoomGroup).not.toBeNull();
    expect(zoomGroup?.querySelectorAll('[role="group"][aria-label="Map pan controls"] button')).toHaveLength(
      4
    );
    expect(zoomGroup?.querySelectorAll(':scope > button')).toHaveLength(3);
  });

  it('resets journey to All (N) when dismissing a stepped stop via close button or Escape, sets data-drawer-expanded, and uses variable-anchor labels + dark-mode route contrast', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ version: 8, sources: {}, layers: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const container = mountEl(
      <MemoryRouter initialEntries={['/map']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <MapHistoryHarness />
          <MapPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    const findButton = (pattern: RegExp): HTMLButtonElement | undefined =>
      Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        pattern.test(b.getAttribute('aria-label') || b.textContent || '')
      );

    // Step to Stop 1 (stepIndex = 0) via Next ->
    act(() => {
      findButton(/next/i)?.click();
    });
    await flushUi();
    expect(container.querySelector('[aria-label="Selected stop details"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="map-url"]')?.textContent).toContain('year=1845');
    expect(findButton(/all \(\d+\)/i)?.className).not.toContain('active');

    // Expand drawer -> data-drawer-expanded="true" on main
    const mainEl = container.querySelector('main#main-content');
    expect(mainEl?.getAttribute('data-drawer-expanded')).toBeNull();
    act(() => {
      findButton(/details/i)?.click();
    });
    await flushUi();
    expect(mainEl?.getAttribute('data-drawer-expanded')).toBe('true');

    // Dismiss via Close button -> resets stepIndex so All (3) becomes active and URL clears year/stop
    act(() => {
      findButton(/close stop details/i)?.click();
    });
    await flushUi();
    expect(container.querySelector('[aria-label="Selected stop details"]')).toBeNull();
    expect(mainEl?.getAttribute('data-drawer-expanded')).toBeNull();
    expect(findButton(/all \(\d+\)/i)?.className).toContain('active');
    expect(container.querySelector('[data-testid="map-url"]')?.textContent).toBe('/map');

    // Step again and dismiss via Escape -> also resets stepIndex cleanly
    act(() => {
      findButton(/next/i)?.click();
    });
    await flushUi();
    expect(container.querySelector('[data-testid="map-url"]')?.textContent).toContain('year=1845');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flushUi();
    expect(container.querySelector('[aria-label="Selected stop details"]')).toBeNull();
    expect(findButton(/all \(\d+\)/i)?.className).toContain('active');
    expect(container.querySelector('[data-testid="map-url"]')?.textContent).toBe('/map');

    // Verify mapLibreLayers variable-anchor label layout and dark-mode route/guide contrast
    const addedLayers: Array<{
      id?: string;
      layout?: Record<string, unknown>;
      paint?: Record<string, unknown>;
    }> = [];
    const painted: Array<[string, string, unknown]> = [];
    const darkMapStub = {
      getSource: () => undefined,
      addSource: () => {},
      addLayer: (spec: {
        id?: string;
        layout?: Record<string, unknown>;
        paint?: Record<string, unknown>;
      }) => {
        addedLayers.push(spec);
      },
      getLayer: (id: string) =>
        [
          'migration-guide',
          'migration-route',
          'migration-route-dash',
          'migration-labels',
          'migration-label-selected',
        ].includes(id)
          ? { id }
          : undefined,
      getStyle: () => ({ layers: [] }),
      getCanvas: () => ({ style: { cursor: '' } }),
      on: () => {},
      setPaintProperty: (id: string, prop: string, val: unknown) => {
        painted.push([id, prop, val]);
      },
    } as unknown as MapLibreMap;

    syncFamilyOverlay(darkMapStub, { type: 'FeatureCollection', features: [] }, () => {}, true);
    const labelLayer = addedLayers.find((l) => l.id === 'migration-labels');
    const selectedLabelLayer = addedLayers.find((l) => l.id === 'migration-label-selected');
    expect(labelLayer?.layout?.['text-anchor']).toEqual(['get', 'labelAnchor']);
    expect(labelLayer?.layout?.['text-justify']).toBe('auto');
    expect(labelLayer?.layout?.['text-variable-anchor']).toBeUndefined();
    expect(labelLayer?.layout?.['text-radial-offset']).toBe(0.9);
    expect(labelLayer?.layout?.['text-offset']).toBeUndefined();
    expect(selectedLabelLayer?.layout?.['text-anchor']).toEqual(['get', 'labelAnchor']);
    expect(selectedLabelLayer?.layout?.['text-justify']).toBe('auto');
    expect(selectedLabelLayer?.layout?.['text-variable-anchor']).toBeUndefined();
    expect(selectedLabelLayer?.layout?.['text-radial-offset']).toBe(0.9);
    expect(selectedLabelLayer?.layout?.['text-offset']).toBeUndefined();

    const mobilePadding = computeSafeFitPadding({
      viewportWidth: 390,
      viewportHeight: 844,
      hasSelectedStop: false,
    });
    expect(mobilePadding.left).toBe(48);
    expect(mobilePadding.right).toBe(56);

    expect(addedLayers.find((l) => l.id === 'migration-route')?.paint?.['line-opacity']).toBe(0.9);
    expect(addedLayers.find((l) => l.id === 'migration-guide')?.paint?.['line-opacity']).toBe(0.48);

    applyMapThemeToLayers(darkMapStub, true);
    expect(painted).toContainEqual(['migration-route', 'line-opacity', 0.9]);
    expect(painted).toContainEqual(['migration-guide', 'line-opacity', 0.48]);
    applyMapThemeToLayers(darkMapStub, false);
    expect(painted).toContainEqual(['migration-route', 'line-opacity', 0.78]);
    expect(painted).toContainEqual(['migration-guide', 'line-opacity', 0.32]);
  });

  it('pans the map via CanvasPanControls D-pad (respecting reduced motion) and scopes ArrowLeft/ArrowRight off the MapLibre canvas', async () => {
    const startCount = mapInstances.length;
    const container = mountEl(
      <MemoryRouter initialEntries={['/map']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <MapPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    const mapInstance = mapInstances[startCount];
    expect(mapInstance).toBeDefined();

    // Clicking each directional pan button calls map.panBy with expected offsets
    const panUp = container.querySelector<HTMLButtonElement>('button[aria-label="Pan up"]');
    const panDown = container.querySelector<HTMLButtonElement>('button[aria-label="Pan down"]');
    const panLeft = container.querySelector<HTMLButtonElement>('button[aria-label="Pan left"]');
    const panRight = container.querySelector<HTMLButtonElement>('button[aria-label="Pan right"]');
    expect(panUp).not.toBeNull();
    expect(panDown).not.toBeNull();
    expect(panLeft).not.toBeNull();
    expect(panRight).not.toBeNull();

    act(() => {
      panUp?.click();
      panDown?.click();
      panLeft?.click();
      panRight?.click();
    });

    expect(mapInstance?.panByCalls.map((c) => c.offset)).toEqual([
      [0, -120],
      [0, 120],
      [-120, 0],
      [120, 0],
    ]);

    // Respects prefers-reduced-motion: reduce with duration: 0
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    try {
      act(() => {
        panRight?.click();
      });
      expect(mapInstance?.panByCalls.at(-1)).toEqual({
        offset: [120, 0],
        options: { duration: 0 },
      });
    } finally {
      window.matchMedia = origMatchMedia;
    }

    // Focusing the MapLibre canvas and pressing ArrowRight/ArrowLeft does NOT preventDefault or step stops
    const canvas = mapInstance?.getCanvas();
    expect(canvas).toBeDefined();
    canvas?.focus();
    const rightOnCanvas = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    const leftOnCanvas = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      canvas?.dispatchEvent(rightOnCanvas);
      canvas?.dispatchEvent(leftOnCanvas);
    });
    await flushUi();
    expect(rightOnCanvas.defaultPrevented).toBe(false);
    expect(leftOnCanvas.defaultPrevented).toBe(false);
    expect(container.querySelector('[aria-label="Selected stop details"]')).toBeNull();

    // Pressing ArrowRight on an interactive control outside .map-bottom-dock (e.g., Pan right button) does NOT step stops
    const rightOnControl = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      panRight?.focus();
      panRight?.dispatchEvent(rightOnControl);
    });
    await flushUi();
    expect(rightOnControl.defaultPrevented).toBe(false);
    expect(container.querySelector('[aria-label="Selected stop details"]')).toBeNull();

    // Pressing ArrowRight inside .map-bottom-dock DOES step to the first stop
    const nextBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.map-bottom-dock button')).find(
      (b) => /next/i.test(b.textContent ?? '') || /next/i.test(b.getAttribute('aria-label') ?? '')
    );
    expect(nextBtn).not.toBeNull();
    const rightInDock = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      nextBtn?.focus();
      nextBtn?.dispatchEvent(rightInDock);
    });
    await flushUi();
    expect(rightInDock.defaultPrevented).toBe(true);
    expect(container.querySelector('[aria-label="Selected stop details"]')).not.toBeNull();
  });

  it('renders MapErrorShell, MapLoadingShell, and MapEmptyCanvasOverlay across edit/onboarding variants', async () => {
    const openGuide = vi.fn();
    const fakeOnboarding = {
      openGuide,
    } as unknown as OnboardingContextValue;

    const emptyEditable = mountEl(
      <MemoryRouter initialEntries={['/map']}>
        <MapEmptyCanvasOverlay canEdit onboarding={fakeOnboarding} />
      </MemoryRouter>
    );
    await flushUi();
    expect(emptyEditable.textContent).toContain('Add a place or event');
    const guideBtn = Array.from(emptyEditable.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Open Map guide')
    );
    expect(guideBtn).toBeDefined();
    act(() => {
      guideBtn?.click();
    });
    expect(openGuide).toHaveBeenCalledWith('core-map-timeline');

    const emptyReadOnly = mountEl(
      <MemoryRouter initialEntries={['/map']}>
        <MapEmptyCanvasOverlay canEdit={false} onboarding={null} />
      </MemoryRouter>
    );
    await flushUi();
    expect(emptyReadOnly.textContent).toContain('Browse People');
    expect(emptyReadOnly.querySelectorAll('button')).toHaveLength(0);

    const baseEmptyConfig = parseKinloomConfig({
      site: {
        title: 'Empty Archive',
        familyName: 'Alder',
        gedcomSourceName: 'EMPTY_TEST',
      },
    });
    const { bundle: emptyBundle } = compileArchive({
      siteConfig: baseEmptyConfig,
      mode: 'public',
      people: [],
      places: [],
      sources: [],
      events: [],
      kinship: [],
    });
    const noFamilyConfig: KinloomSiteConfig = {
      ...baseEmptyConfig,
      site: {
        ...baseEmptyConfig.site,
        familyName: '',
      },
    };

    const emptyMapPage = mountEl(
      <MemoryRouter initialEntries={['/map']}>
        <ArchiveProvider siteConfig={noFamilyConfig} initialBundle={emptyBundle}>
          <MapPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    expect(emptyMapPage.textContent).toContain('No mapped locations yet');

    const loadingShell = mountEl(
      <MemoryRouter initialEntries={['/map']}>
        <ArchiveProvider siteConfig={noFamilyConfig} initialBundle={emptyBundle}>
          <MapLoadingShell pageHeading="Migration Map" />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    expect(loadingShell.querySelector('output')).not.toBeNull();

    const errorShell = mountEl(
      <MemoryRouter initialEntries={['/map']}>
        <ArchiveProvider siteConfig={noFamilyConfig} initialBundle={emptyBundle}>
          <MapErrorShell pageHeading="Migration Map" error="Network offline" />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    expect(errorShell.textContent).toContain('Network offline');
    expect(errorShell.querySelector('[role="alert"] button')?.textContent).toContain('Reload archive');
  });

  it('announces MapPage route mode switches, filter changes, and resets while suppressing during playback', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ version: 8, sources: {}, layers: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const container = mountEl(
      <MemoryRouter initialEntries={['/map']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <MapPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    const mainEl = container.querySelector('main');
    const getLiveTexts = (): string[] =>
      Array.from(mainEl?.querySelectorAll<HTMLElement>('[role="status"][aria-live="polite"]') ?? []).map(
        (el) => el.textContent ?? ''
      );

    expect(mainEl?.querySelectorAll('[role="status"][aria-live="polite"]').length).toBeGreaterThanOrEqual(1);
    expect(getLiveTexts().some((text) => text.includes('Chronological'))).toBe(false);

    // Switch route mode to Chronological
    const chronoBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Chronological')
    );
    expect(chronoBtn).toBeDefined();
    act(() => {
      chronoBtn?.click();
    });
    await flushUi();
    expect(getLiveTexts().some((text) => text.includes('Route mode: Chronological.'))).toBe(true);

    // Change era filter
    const stageSelect = container.querySelector<HTMLSelectElement>('[data-map-stage-label="true"] select');
    expect(stageSelect).not.toBeNull();
    if (stageSelect) {
      setSelectValue(stageSelect, 'seaboard');
      await flushUi();
      expect(getLiveTexts().some((text) => text.includes('Filtered to'))).toBe(true);

      setSelectValue(stageSelect, 'all');
      await flushUi();
      expect(getLiveTexts().some((text) => text.includes('Filters cleared. Showing'))).toBe(true);
    }

    // Start playback and verify filter/mode status stays quiet while playing
    const playBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Play Route')
    );
    expect(playBtn).toBeDefined();
    act(() => {
      playBtn?.click();
    });
    await flushUi();

    const byPersonBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('By Person')
    );
    if (byPersonBtn) {
      act(() => {
        byPersonBtn.click();
      });
      await flushUi();
      expect(getLiveTexts().some((text) => text.includes('Route mode: By Person.'))).toBe(false);
    }
  });

  it('does not reset camera via fitBounds when selecting a stop', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ version: 8, sources: {}, layers: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    mapInstances.length = 0;

    const container = mountEl(
      <MemoryRouter initialEntries={['/map']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <MapPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    const mapInst = mapInstances.at(-1);
    expect(mapInst).toBeDefined();
    const initialFitCount = mapInst?.fitBoundsCalls ?? 0;

    const nextBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.map-bottom-dock button')).find(
      (b) => /next/i.test(b.textContent ?? '') || /next/i.test(b.getAttribute('aria-label') ?? '')
    );
    expect(nextBtn).toBeDefined();
    act(() => {
      nextBtn?.click();
    });
    await flushUi();
    await flushUi();

    expect(mapInst?.fitBoundsCalls).toBe(initialFitCount);
  });

  it('hit-tests map stops with a padded WCAG bbox, picks the nearest projected stop, and clears on miss', () => {
    const origInnerWidth = window.innerWidth;
    const origMatchMedia = window.matchMedia;
    const setPointerEnv = (width: number, coarse: boolean): void => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn((query: string) => ({
          matches: query === '(pointer: coarse)' ? coarse : false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        })),
      });
    };

    try {
      const createStubMap = (options: {
        readonly hits: Array<{
          readonly properties?: Record<string, unknown>;
          readonly geometry?: { readonly type: string; readonly coordinates?: readonly number[] };
        }>;
        readonly project?: ((lngLat: [number, number]) => { x: number; y: number }) | undefined;
      }) => {
        const addedLayers: Array<{ id?: string; paint?: Record<string, unknown> }> = [];
        const queries: Array<unknown> = [];
        let clickHandler: ((ev: { point: { x: number; y: number } }) => void) | undefined;
        let currentHits = options.hits;
        const stub = {
          getSource: () => undefined,
          addSource: () => {},
          addLayer: (spec: { id?: string; paint?: Record<string, unknown> }) => {
            addedLayers.push(spec);
          },
          getLayer: (id: string) => (id === STOP_LAYER_ID ? { id } : undefined),
          getCanvas: () => ({ style: { cursor: '' } }),
          on: (event: string, arg2: unknown) => {
            if (event === 'click' && typeof arg2 === 'function') {
              clickHandler = arg2 as (ev: { point: { x: number; y: number } }) => void;
            }
          },
          queryRenderedFeatures: (geometry: unknown) => {
            queries.push(geometry);
            return currentHits;
          },
          ...(options.project ? { project: options.project } : {}),
        } as unknown as MapLibreMap;
        return {
          stub,
          addedLayers,
          queries,
          setHits: (next: typeof options.hits) => {
            currentHits = next;
          },
          click: (x: number, y: number) => clickHandler?.({ point: { x, y } }),
        };
      };

      const emptyCollection = { type: 'FeatureCollection' as const, features: [] };

      // 1. Desktop fine pointer: hitRadius = 12 (24x24px) + nearest-stop tie-breaking
      setPointerEnv(1280, false);
      const desktopSelected: Array<string | null> = [];
      const desktopMap = createStubMap({
        hits: [
          { properties: { id: 99 }, geometry: { type: 'Point', coordinates: [-100, 40] } },
          { properties: { id: 'stop-far' }, geometry: { type: 'Point', coordinates: [-80, 40] } },
          { properties: { id: 'stop-near' }, geometry: { type: 'Point', coordinates: [-82, 41] } },
        ],
        project: ([lng]) => (lng === -80 ? { x: 110, y: 200 } : { x: 102, y: 201 }),
      });
      syncFamilyOverlay(desktopMap.stub, emptyCollection, (id) => desktopSelected.push(id), false);
      const desktopStopLayer = desktopMap.addedLayers.find((l) => l.id === STOP_LAYER_ID);
      expect(desktopStopLayer?.paint?.['circle-radius']).toEqual([
        'case',
        ['any', ['boolean', ['feature-state', 'selected'], false], ['==', ['get', 'selected'], true]],
        9,
        5,
      ]);
      expect(desktopStopLayer?.paint?.['circle-stroke-width']).toBe(1.5);

      desktopMap.click(100, 200);
      expect(desktopMap.queries[0]).toEqual([
        [88, 188],
        [112, 212],
      ]);
      expect(desktopSelected).toEqual(['stop-near']);

      // Click miss clears selection to null
      desktopMap.setHits([]);
      desktopMap.click(300, 300);
      expect(desktopSelected).toEqual(['stop-near', null]);

      // Non-Point geometries fall back to first feature
      desktopMap.setHits([
        { properties: { id: 'stop-fallback' }, geometry: { type: 'LineString', coordinates: [] } },
        { properties: { id: 'stop-second' }, geometry: { type: 'LineString', coordinates: [] } },
      ]);
      desktopMap.click(100, 200);
      expect(desktopSelected.at(-1)).toBe('stop-fallback');

      // 2. Coarse pointer / mobile viewport: hitRadius = 22 (44x44px) and 6/10px stop radius
      setPointerEnv(390, true);
      const mobileSelected: Array<string | null> = [];
      const mobileMap = createStubMap({
        hits: [
          { properties: { id: 'stop-first' }, geometry: { type: 'Point', coordinates: [-157.8, 21.3] } },
          { properties: { id: 'stop-second' }, geometry: { type: 'Point', coordinates: [-122.4, 37.7] } },
        ],
        // Intentionally omit map.project to verify fallback to first feature in minimal mocks
      });
      syncFamilyOverlay(mobileMap.stub, emptyCollection, (id) => mobileSelected.push(id), true);
      const mobileStopLayer = mobileMap.addedLayers.find((l) => l.id === STOP_LAYER_ID);
      expect(mobileStopLayer?.paint?.['circle-radius']).toEqual([
        'case',
        ['any', ['boolean', ['feature-state', 'selected'], false], ['==', ['get', 'selected'], true]],
        10,
        6,
      ]);
      expect(mobileStopLayer?.paint?.['circle-stroke-width']).toBe(1.75);

      mobileMap.click(100, 200);
      expect(mobileMap.queries[0]).toEqual([
        [78, 178],
        [122, 222],
      ]);
      expect(mobileSelected).toEqual(['stop-first']);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: origMatchMedia });
    }
  });

  it('never falls back to light archivalIndigo for unmapped lineageStage in dark mode overlay or popover card', () => {
    const unmappedStop: MigrationStop = {
      id: 'stop-pacific',
      eventId: 'evt-pacific',
      year: 1888,
      displayDate: '1888',
      title: 'Arrived in Pacific harbor',
      lineageStage: 'unmapped-pacific',
      place: {
        id: 'pl-pacific',
        slug: 'pacific-harbor',
        name: 'Pacific Harbor',
        full_name: 'Pacific Harbor, Territory',
        place_type: 'town',
        parent_id: null,
        lat: 21.31,
        lng: -157.86,
      },
      personNames: ['Sidney Jones'],
      personSlugs: ['sidney-jones'],
    };
    const mappedStop: MigrationStop = {
      ...unmappedStop,
      id: 'stop-seaboard',
      eventId: 'evt-seaboard',
      year: 1860,
      displayDate: '1860',
      lineageStage: 'seaboard',
    };
    const darkStageColors = new Map([['seaboard', KINLOOM_DARK_COLOR_TOKENS.verdigrisSage]]);
    const overlay = buildFamilyOverlay({
      stops: [mappedStop, unmappedStop],
      visibleStops: [mappedStop, unmappedStop],
      segments: [],
      allSegments: [],
      stepIndex: -1,
      selectedStopId: unmappedStop.id,
      personFilter: 'all',
      stageColors: darkStageColors,
    });

    const unmappedFeature = overlay.features.find(
      (f) => (f.properties as { id?: string } | null)?.id === 'stop-pacific'
    );
    const mappedFeature = overlay.features.find(
      (f) => (f.properties as { id?: string } | null)?.id === 'stop-seaboard'
    );
    expect(unmappedFeature?.properties).not.toHaveProperty('color');
    expect((mappedFeature?.properties as { color?: string } | null)?.color).toBe(
      KINLOOM_DARK_COLOR_TOKENS.verdigrisSage
    );

    // Dark-mode MapLibre layers coalesce missing color property to dark stopDefault (parchmentHeading)
    const painted: Array<[string, string, unknown]> = [];
    const addedLayers: Array<{ id?: string; paint?: Record<string, unknown> }> = [];
    const darkMapStub = {
      getSource: () => undefined,
      addSource: () => {},
      addLayer: (spec: { id?: string; paint?: Record<string, unknown> }) => {
        addedLayers.push(spec);
      },
      getLayer: (id: string) => (id === STOP_LAYER_ID ? { id } : undefined),
      getStyle: () => ({ layers: [] }),
      getCanvas: () => ({ style: { cursor: '' } }),
      on: () => {},
      setPaintProperty: (id: string, prop: string, val: unknown) => {
        painted.push([id, prop, val]);
      },
    } as unknown as MapLibreMap;

    syncFamilyOverlay(darkMapStub, overlay, () => {}, true);
    const stopLayer = addedLayers.find((l) => l.id === STOP_LAYER_ID);
    expect(stopLayer?.paint?.['circle-color']).toEqual([
      'coalesce',
      ['get', 'color'],
      KINLOOM_DARK_COLOR_TOKENS.parchmentHeading,
    ]);

    applyMapThemeToLayers(darkMapStub, true);
    expect(painted).toContainEqual([
      STOP_LAYER_ID,
      'circle-color',
      ['coalesce', ['get', 'color'], KINLOOM_DARK_COLOR_TOKENS.parchmentHeading],
    ]);

    // MapStopPopoverCard uses theme-reactive var(--surface-header) instead of archivalIndigo
    const cardContainer = mountEl(
      <MemoryRouter>
        <MapStopPopoverCard
          cardRef={createRef<HTMLDivElement>()}
          selectedStop={unmappedStop}
          cardSide="right"
          drawerExpanded={false}
          stageColorMap={darkStageColors}
          stageLabelMap={new Map()}
          onToggleDrawer={() => {}}
          onCloseStop={() => {}}
        />
      </MemoryRouter>
    );
    const eyebrow = cardContainer.querySelector<HTMLElement>('.map-stop-eyebrow');
    expect(eyebrow).not.toBeNull();
    expect(eyebrow?.style.color).toBe('var(--surface-header)');
    expect(eyebrow?.style.color.toLowerCase()).not.toContain(
      KINLOOM_COLOR_TOKENS.archivalIndigo.toLowerCase()
    );
  });

  it('defaults to modern archival OpenFreeMap basemap without fetching OHM, and recovers opt-in OHM on retry 2', async () => {
    resetCachedOhmStyle();
    vi.useFakeTimers();
    try {
      const validStyle = { version: 8, sources: {}, layers: [] };
      let ohmAttempts = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async function (
        this: unknown,
        input: RequestInfo | URL
      ) {
        if (this !== globalThis) {
          throw new TypeError('Illegal invocation');
        }
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url !== OHM_STYLE_URL) {
          return new Response(JSON.stringify({}), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        ohmAttempts += 1;
        if (ohmAttempts < 3) {
          throw new Error(`transient failure ${ohmAttempts}`);
        }
        return new Response(JSON.stringify(validStyle), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      const container = mountEl(
        <MemoryRouter initialEntries={['/map']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
            <MapPage />
          </ArchiveProvider>
        </MemoryRouter>
      );

      // Mount rAF completes immediately in modern mode with ZERO OHM fetches
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(ohmAttempts).toBe(0);
      expect(container.querySelector('.map-canvas')?.getAttribute('data-basemap-mode')).toBe('modern');
      expect(container.textContent).not.toContain('Retry historical map');

      // Opt into Historical borders (triggers attempt 1 -> fails -> enters retrying state)
      const historicalToggle = container.querySelector<HTMLButtonElement>('[data-map-basemap-toggle="true"]');
      expect(historicalToggle).not.toBeNull();
      expect(historicalToggle?.getAttribute('aria-pressed')).toBe('false');
      act(() => {
        historicalToggle?.click();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(historicalToggle?.getAttribute('aria-pressed')).toBe('true');
      expect(ohmAttempts).toBe(1);
      expect(container.querySelector('.map-canvas')?.getAttribute('data-basemap-mode')).toBe('offline');
      expect(container.textContent).not.toContain('Retry historical map');

      // Retry 1 after 1500ms (still fails -> schedules retry 2)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(ohmAttempts).toBe(2);
      expect(container.querySelector('.map-canvas')?.getAttribute('data-basemap-mode')).toBe('offline');
      expect(container.textContent).not.toContain('Retry historical map');

      // Retry 2 after 4000ms (succeeds -> transitions to ready)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(ohmAttempts).toBe(3);
      expect(container.querySelector('.map-canvas')?.getAttribute('data-basemap-mode')).toBe('ready');
      expect(container.textContent).not.toContain('Retry historical map');

      // Toggle back to modern mode swaps back cleanly
      act(() => {
        historicalToggle?.click();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(historicalToggle?.getAttribute('aria-pressed')).toBe('false');
      expect(container.querySelector('.map-canvas')?.getAttribute('data-basemap-mode')).toBe('modern');
    } finally {
      vi.useRealTimers();
      resetCachedOhmStyle();
    }
  });

  it('shows Retry historical map button after opt-in OHM retries exhaust and recovers via manual click and online event', async () => {
    resetCachedOhmStyle();
    vi.useFakeTimers();
    try {
      const validStyle = { version: 8, sources: {}, layers: [] };
      let shouldFail = true;
      let ohmAttempts = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async function (
        this: unknown,
        input: RequestInfo | URL
      ) {
        if (this !== globalThis) {
          throw new TypeError('Illegal invocation');
        }
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url !== OHM_STYLE_URL) {
          return new Response(JSON.stringify({}), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        ohmAttempts += 1;
        if (shouldFail) {
          throw new Error('offline');
        }
        return new Response(JSON.stringify(validStyle), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      const container = mountEl(
        <MemoryRouter initialEntries={['/map']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
            <MapPage />
          </ArchiveProvider>
        </MemoryRouter>
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      const toggleBtn = container.querySelector<HTMLButtonElement>('[data-map-basemap-toggle="true"]');
      act(() => {
        toggleBtn?.click();
      });

      // Exhaust initial attempt + 2 backoff retries (1500ms + 4000ms)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(ohmAttempts).toBe(3);
      expect(container.querySelector('.map-canvas')?.getAttribute('data-basemap-mode')).toBe('offline');
      expect(container.textContent).not.toContain('Showing offline paper basemap');
      const retryBtn = Array.from(container.querySelectorAll('button')).find(
        (btn) => btn.textContent?.trim() === 'Retry historical map'
      );
      expect(retryBtn).toBeDefined();

      // Recover via manual retry button click
      shouldFail = false;
      act(() => {
        retryBtn?.click();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(ohmAttempts).toBe(4);
      expect(container.querySelector('.map-canvas')?.getAttribute('data-basemap-mode')).toBe('ready');
      expect(container.textContent).not.toContain('Retry historical map');

      // Also verify window 'online' event recovers a failed historical map instance
      resetCachedOhmStyle();
      shouldFail = true;
      const onlineContainer = mountEl(
        <MemoryRouter initialEntries={['/map']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
            <MapPage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      const onlineToggle = onlineContainer.querySelector<HTMLButtonElement>(
        '[data-map-basemap-toggle="true"]'
      );
      act(() => {
        onlineToggle?.click();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(onlineContainer.querySelector('.map-canvas')?.getAttribute('data-basemap-mode')).toBe('offline');
      expect(onlineContainer.textContent).toContain('Retry historical map');

      shouldFail = false;
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(onlineContainer.querySelector('.map-canvas')?.getAttribute('data-basemap-mode')).toBe('ready');
      expect(onlineContainer.textContent).not.toContain('Retry historical map');
    } finally {
      vi.useRealTimers();
      resetCachedOhmStyle();
    }
  });

  it('binds default fetch to globalThis, raises default timeout to 12s, and aborts via AbortController on timeout', async () => {
    expect(DEFAULT_OHM_STYLE_TIMEOUT_MS).toBe(12_000);

    // Default fetch must preserve globalThis receiver (prevents strict-mode WebKit Illegal invocation)
    resetCachedOhmStyle();
    let seenReceiver: unknown = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async function (this: unknown) {
      seenReceiver = this;
      if (this !== globalThis) {
        throw new TypeError('Illegal invocation');
      }
      return new Response(JSON.stringify({ version: 8, sources: {}, layers: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const style = await loadArchivalOhmStyle(OVERVIEW_REFERENCE_YEAR);
    expect(seenReceiver).toBe(globalThis);
    expect(style.version).toBe(8);

    // Timeout aborts the AbortController signal cleanly without unhandled rejections
    resetCachedOhmStyle();
    let capturedSignal: AbortSignal | undefined;
    const abortableFetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }) as typeof fetch;

    await expect(loadArchivalOhmStyle(OVERVIEW_REFERENCE_YEAR, abortableFetch, false, 15)).rejects.toThrow(
      /Timed out after 15ms/
    );
    expect(capturedSignal?.aborted).toBe(true);

    // Gracefully handles environments where AbortController is unavailable
    resetCachedOhmStyle();
    const originalAbortController = globalThis.AbortController;
    vi.stubGlobal('AbortController', undefined);
    try {
      const noAbortFetch = (() => new Promise<Response>(() => {})) as typeof fetch;
      await expect(loadArchivalOhmStyle(OVERVIEW_REFERENCE_YEAR, noAbortFetch, false, 15)).rejects.toThrow(
        /Timed out after 15ms/
      );
    } finally {
      vi.stubGlobal('AbortController', originalAbortController);
      resetCachedOhmStyle();
    }
  });

  it('keeps MapStopDrawerAndDock memoized with zero re-renders when MapPage switches basemap style', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
    const playbackBarSpy = vi.spyOn(mapPlaybackBarModule, 'MapPlaybackBar');

    const container = mountEl(
      <MemoryRouter initialEntries={['/map']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <MapPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    expect(playbackBarSpy.mock.calls.length).toBeGreaterThan(0);
    playbackBarSpy.mockClear();

    const historicalBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      /historical/i.test(b.textContent || b.getAttribute('aria-label') || '')
    );
    expect(historicalBtn).toBeDefined();

    act(() => {
      historicalBtn?.click();
    });
    await flushUi();

    expect(container.querySelector('.map-canvas')?.getAttribute('data-basemap-mode')).toBe('pending');
    expect(playbackBarSpy).toHaveBeenCalledTimes(0);
  });

  it('does not call map.resize() when toolbar or dock resizes (preventing mid-drag touch freeze) and collapses compact attribution on mount', async () => {
    const observers: Array<{
      callback: ResizeObserverCallback;
      targets: Element[];
    }> = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      private record: { callback: ResizeObserverCallback; targets: Element[] };
      constructor(callback: ResizeObserverCallback) {
        this.record = { callback, targets: [] };
        observers.push(this.record);
      }
      observe(target: Element): void {
        this.record.targets.push(target);
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));

    try {
      const instancesBefore = mapInstances.length;
      const container = mountEl(
        <MemoryRouter initialEntries={['/map']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
            <MapPage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await flushUi();
      await flushUi();

      const mapInstance = mapInstances[instancesBefore];
      expect(mapInstance).toBeDefined();

      // Compact attribution should be collapsed immediately on mount (no dark-mode white pill flash)
      const attrib = container.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact');
      expect(attrib).not.toBeNull();
      expect(attrib?.hasAttribute('open')).toBe(false);
      expect(attrib?.classList.contains('maplibregl-compact-show')).toBe(false);

      const host = container.querySelector<HTMLElement>('.map-canvas');
      const toolbar = container.querySelector<HTMLElement>('.map-toolbar');
      expect(host).not.toBeNull();
      expect(toolbar).not.toBeNull();

      const mapObserver = observers.find((obs) => host && obs.targets.includes(host));
      expect(mapObserver).toBeDefined();

      const fireResize = (target: Element, width: number, height: number): void => {
        const entry = {
          target,
          contentRect: { width, height } as DOMRectReadOnly,
        } as ResizeObserverEntry;
        mapObserver?.callback([entry], {} as ResizeObserver);
      };

      // Toolbar width shrink (caused by topbar auto-hiding mid-drag) must NOT call map.resize()
      if (toolbar) {
        fireResize(toolbar, 318, 44);
      }
      expect(mapInstance?.resizeCalls).toBe(0);

      // Host callback with unchanged 0x0 dimensions must NOT call map.resize()
      if (host) {
        fireResize(host, 0, 0);
      }
      expect(mapInstance?.resizeCalls).toBe(0);

      // Actual host canvas resize MUST call map.resize() once, and repeat with same size must NOT
      if (host) {
        fireResize(host, 390, 844);
        fireResize(host, 390, 844);
      }
      expect(mapInstance?.resizeCalls).toBe(1);
    } finally {
      vi.stubGlobal('ResizeObserver', OriginalResizeObserver);
    }
  });
});
