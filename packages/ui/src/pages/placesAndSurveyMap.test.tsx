/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchiveBundle, KinloomSiteConfig, Place } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GlobalSearchModal } from '../components/GlobalSearchModal.js';
import { LocalSurveyMap } from '../components/LocalSurveyMap.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import {
  abbreviateSurveyLabel,
  bearingToCardinal,
  boxesOverlap,
  boxIntersectsCircleStroke,
  boxIntersectsRectStroke,
  boxIntersectsSegment,
  computeBearingDegrees,
  computeCenterLabelPlacement,
  computeEdgeBadgeLayouts,
  computeLeaderEndpoint,
  computeSurveyLabelLayout,
  estimateMonoTextWidth,
  estimateUiTextWidth,
  projectAdaptiveSurveyPlaces,
  type SurveyBox,
} from '../lib/surveyMapLayout.js';
import { PlacePage } from './PlacePage.js';
import { PlacesIndexPage } from './PlacesIndexPage.js';
import {
  buildPlaceDetailSearchParams,
  computeOccupancyDecadeTicks,
  parsePlaceDetailSearchParams,
} from './place/placeViewModel.js';

function must<T>(val: T | undefined, label = 'value'): T {
  if (val === undefined) throw new Error(`Expected ${label}`);
  return val;
}

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_SRC = resolve(HERE, '..');

function makePlace(overrides: Partial<Place> & { id: string; slug: string; name: string }): Place {
  return {
    full_name: `${overrides.name}, Sangamon County, Illinois`,
    place_type: 'town',
    parent_id: null,
    lat: 39.78,
    lng: -89.65,
    ...overrides,
  };
}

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

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

const UrlReadout: React.FC = () => {
  const loc = useLocation();
  return <output data-testid="place-url">{`${loc.pathname}${loc.search}`}</output>;
};

describe('surveyMapLayout adaptive scale, edge badges, abbreviations, and collision-free labels (#61)', () => {
  it('abbreviates County/Township/Mount/Fort/Saint before truncation and memoizes adaptive projections', () => {
    expect(abbreviateSurveyLabel('Chester County')).toBe('Chester Co.');
    expect(abbreviateSurveyLabel('Pigeon Creek Township')).toBe('Pigeon Creek Twp.');
    expect(abbreviateSurveyLabel('Mount Pulaski')).toBe('Mt. Pulaski');
    expect(abbreviateSurveyLabel('Fort Wayne')).toBe('Ft. Wayne');
    expect(abbreviateSurveyLabel('Saint Louis')).toBe('St. Louis');

    const center = makePlace({ id: 'pl_center', slug: 'center', name: 'Center', lat: 39.78, lng: -89.65 });
    const distantNorth = makePlace({
      id: 'pl_north75',
      slug: 'north-75',
      name: 'Peoria',
      lat: 40.87,
      lng: -89.65,
    });
    const farEast = makePlace({
      id: 'pl_far',
      slug: 'far-east',
      name: 'Cleveland',
      lat: 41.49,
      lng: -81.69,
    });
    const placesList = [center, distantNorth, farEast];

    const projection = projectAdaptiveSurveyPlaces({
      center,
      allPlaces: placesList,
      width: 720,
      height: 200,
      maxRadiusMiles: 42,
      highlightRadiusMiles: 15,
    });
    const projectionCached = projectAdaptiveSurveyPlaces({
      center,
      allPlaces: placesList,
      width: 720,
      height: 200,
      maxRadiusMiles: 42,
      highlightRadiusMiles: 15,
    });
    expect(projectionCached).toBe(projection);

    expect(projection.didAutoScale).toBe(true);
    expect(projection.effectiveMaxRadiusMiles).toBeGreaterThan(42);
    expect(projection.effectiveMaxRadiusMiles).toBeLessThanOrEqual(250);
    expect(projection.inBoundsMarkers.map((m) => m.place.id)).toEqual(['pl_north75']);

    for (const marker of projection.inBoundsMarkers) {
      expect(marker.x).toBeGreaterThanOrEqual(14);
      expect(marker.x).toBeLessThanOrEqual(720 - 14);
      expect(marker.y).toBeGreaterThanOrEqual(14);
      expect(marker.y).toBeLessThanOrEqual(200 - 14);
    }
  });

  it('partitions due-north out-of-bounds neighbors into clamped compass-edge indicators instead of off-canvas rays', () => {
    const center = makePlace({ id: 'pl_center', slug: 'center', name: 'Center', lat: 39.78, lng: -89.65 });
    const nearbyEast = makePlace({
      id: 'pl_near',
      slug: 'near',
      name: 'Riverton',
      lat: 39.84,
      lng: -89.54,
    });
    const ninetyNorth = makePlace({
      id: 'pl_north90',
      slug: 'north-90',
      name: 'LaSalle',
      lat: 41.08,
      lng: -89.65,
    });
    const isolatedFar = makePlace({
      id: 'pl_far_only',
      slug: 'far-only',
      name: 'Boston',
      lat: 42.36,
      lng: -71.06,
    });

    const projection = projectAdaptiveSurveyPlaces({
      center,
      allPlaces: [center, nearbyEast, ninetyNorth],
      width: 720,
      height: 200,
      maxRadiusMiles: 42,
      highlightRadiusMiles: 15,
    });

    expect(projection.didAutoScale).toBe(false);
    expect(projection.inBoundsMarkers.map((m) => m.place.id)).toEqual(['pl_near']);
    expect(projection.edgeIndicators.map((e) => e.place.id)).toEqual(['pl_north90']);
    expect(projection.edgeIndicators[0]?.cardinal).toBe('N');
    expect(projection.edgeIndicators[0]?.arrow).toBe('↑');
    expect(projection.edgeIndicators[0]?.edgeY).toBeGreaterThanOrEqual(18);
    expect(projection.edgeIndicators[0]?.edgeY).toBeLessThanOrEqual(200 - 18);

    const isolatedProj = projectAdaptiveSurveyPlaces({
      center,
      allPlaces: [center, isolatedFar],
      width: 720,
      height: 200,
      maxRadiusMiles: 42,
      highlightRadiusMiles: 15,
    });
    expect(isolatedProj.inBoundsMarkers).toHaveLength(0);
    expect(isolatedProj.edgeIndicators.map((e) => e.place.id)).toEqual(['pl_far_only']);
    expect(isolatedProj.edgeIndicators[0]?.cardinal).toBe('E');
  });

  it('places dense county cluster labels without overlapping any label, dot, center badge, or compass rose', () => {
    const center = makePlace({
      id: 'pl_center',
      slug: 'center',
      name: 'Springfield',
      lat: 39.78,
      lng: -89.65,
    });
    const cluster: Place[] = [
      center,
      makePlace({ id: 'pl_1', slug: 'p1', name: 'Chatham', lat: 39.68, lng: -89.7 }),
      makePlace({ id: 'pl_2', slug: 'p2', name: 'Riverton', lat: 39.84, lng: -89.54 }),
      makePlace({ id: 'pl_3', slug: 'p3', name: 'Sherman', lat: 39.89, lng: -89.6 }),
      makePlace({ id: 'pl_4', slug: 'p4', name: 'Rochester', lat: 39.75, lng: -89.53 }),
      makePlace({ id: 'pl_5', slug: 'p5', name: 'Pleasant Plains', lat: 39.87, lng: -89.92 }),
      makePlace({ id: 'pl_6', slug: 'p6', name: 'Auburn', lat: 39.59, lng: -89.74 }),
      makePlace({ id: 'pl_7', slug: 'p7', name: 'Williamsville', lat: 39.96, lng: -89.54 }),
    ];

    const width = 720;
    const height = 200;
    const cx = width / 2;
    const cy = height / 2;
    const radiusPx = Math.min((height - 20) * 0.44, (15 / 42) * ((height - 20) / 2));
    const compassBox: SurveyBox = { x1: width - 34, x2: width - 2, y1: 2, y2: 34 };

    const proj = projectAdaptiveSurveyPlaces({
      center,
      allPlaces: cluster,
      width,
      height,
      maxRadiusMiles: 42,
      highlightRadiusMiles: 15,
    });
    const edgeLayouts = computeEdgeBadgeLayouts({
      edgeIndicators: proj.edgeIndicators,
      width,
      height,
      fontSize: 10.5,
      compassBox,
    });
    const edgeBoxes = edgeLayouts.map((b) => b.box);
    const centerPlacement = computeCenterLabelPlacement({
      centerName: center.name,
      markers: proj.inBoundsMarkers,
      edgeBadgeBoxes: edgeBoxes,
      compassBox,
      cx,
      cy,
      width,
      height,
      compact: false,
      isNarrow: false,
      scopeMode: 'radius15',
      radiusPx,
    });
    const labels = computeSurveyLabelLayout({
      markers: proj.inBoundsMarkers,
      centerPlacement,
      edgeBadgeBoxes: edgeBoxes,
      compassBox,
      cx,
      cy,
      width,
      height,
      compact: false,
      isNarrow: false,
      scopeMode: 'radius15',
      radiusPx,
    });

    const placedList = [...labels.values()];
    expect(placedList.length).toBeGreaterThanOrEqual(4);

    for (let i = 0; i < placedList.length; i += 1) {
      const a = placedList[i];
      if (!a) continue;
      expect(a.box.x1).toBeGreaterThanOrEqual(8);
      expect(a.box.x2).toBeLessThanOrEqual(width - 8);
      expect(a.box.y1).toBeGreaterThanOrEqual(8);
      expect(a.box.y2).toBeLessThanOrEqual(height - 6);
      expect(boxesOverlap(a.box, compassBox)).toBe(false);
      expect(boxesOverlap(a.box, centerPlacement.box)).toBe(false);

      for (const m of proj.inBoundsMarkers) {
        const dotBox: SurveyBox = { x1: m.x - 7, x2: m.x + 7, y1: m.y - 7, y2: m.y + 7 };
        expect(boxesOverlap(a.box, dotBox)).toBe(false);
      }
      for (let j = i + 1; j < placedList.length; j += 1) {
        expect(boxesOverlap(a.box, must(placedList[j]).box)).toBe(false);
      }
    }
  });

  it('verifies geometry primitives for circle stroke, segment intersection, and cardinal bearings', () => {
    expect(boxIntersectsCircleStroke({ x1: 95, x2: 105, y1: 45, y2: 55 }, 100, 100, 50, 3)).toBe(true);
    expect(boxIntersectsCircleStroke({ x1: 90, x2: 110, y1: 90, y2: 110 }, 100, 100, 50, 3)).toBe(false);
    expect(boxIntersectsCircleStroke({ x1: 200, x2: 220, y1: 200, y2: 220 }, 100, 100, 50, 3)).toBe(false);

    expect(boxIntersectsSegment({ x1: 40, x2: 60, y1: 40, y2: 60 }, 0, 0, 100, 100)).toBe(true);
    expect(boxIntersectsSegment({ x1: 40, x2: 60, y1: 40, y2: 60 }, 0, 10, 100, 10)).toBe(false);

    const northDeg = computeBearingDegrees(40, -89, 41, -89);
    expect(bearingToCardinal(northDeg)).toEqual({ cardinal: 'N', arrow: '↑' });
    const southWestDeg = computeBearingDegrees(40, -89, 39, -90);
    expect(bearingToCardinal(southWestDeg)).toEqual({ cardinal: 'SW', arrow: '↙' });
  });

  it('renders LocalSurveyMap SVG scale bar, background-matched halos, DMS caption, and interactive compass-edge badge', () => {
    const surveyCss = readFileSync(resolve(UI_SRC, 'components/LocalSurveyMap.module.css'), 'utf8');
    expect(surveyCss).toContain('touch-action: pan-y pinch-zoom;');

    const center = makePlace({ id: 'pl_center', slug: 'center', name: 'Center', lat: 39.78, lng: -89.65 });
    const distant = makePlace({
      id: 'pl_dist',
      slug: 'distant-town',
      name: 'Lexington',
      lat: 38.04,
      lng: -84.5,
    });
    const container = mountEl(
      <MemoryRouter initialEntries={['/place/center']}>
        <Routes>
          <Route
            path="/place/center"
            element={<LocalSurveyMap center={center} allPlaces={[center, distant]} scopeMode="radius15" />}
          />
          <Route path="/place/distant-town" element={<div data-testid="arrived">Arrived Lexington</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(container.querySelector('.survey-scale-bar')).not.toBeNull();
    expect(container.textContent).toContain(`39°46'48"N, 89°39'00"W`);

    const badge = container.querySelector<SVGGElement>('.survey-edge-badge');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toContain('Lexington');

    act(() => {
      badge?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(container.textContent).toContain('Arrived Lexington');
  });
});

describe('PlacesIndexPage Grid alignment and mobile era filter (#61)', () => {
  it('uses minmax(0, 1fr) auto Grid header, unspaced en-dash spans, and no competing migration-stage select', () => {
    const placesCss = readFileSync(resolve(UI_SRC, 'pages/PlacesIndexPage.module.css'), 'utf8');
    expect(placesCss).toContain('grid-template-columns: minmax(0, 1fr) auto;');
    expect(placesCss).toContain('flex-wrap: nowrap;');
    expect(placesCss).toContain('flex-shrink: 0;');
    expect(placesCss).toContain('white-space: nowrap;');

    const manyEras = Array.from({ length: 7 }, (_, i) => ({
      id: `era_${i}`,
      label: `Migration Era ${i + 1}`,
      color: '#7A4612',
      minLat: 30 + i * 2,
      maxLat: 31.9 + i * 2,
    }));

    const siteConfig: KinloomSiteConfig = parseKinloomConfig({
      site: { title: 'Alder Synthetic Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
      migrationEras: manyEras,
    });

    const places: Place[] = manyEras.map((_era, i) =>
      makePlace({
        id: `pl_${i}`,
        slug: `town-${i}`,
        name: `Town ${i + 1}`,
        full_name: `Town ${i + 1}, Long Historical County Subdivision Name, Illinois`,
        lat: 30.5 + i * 2,
        lng: -89.65,
      })
    );

    const { bundle }: { bundle: ArchiveBundle } = compileArchive({
      siteConfig,
      mode: 'public',
      places,
      sources: [{ id: 'src_1', citation: '1880 Census', source_type: 'census', has_primary_source: true }],
      people: [
        {
          id: 'per_a',
          slug: 'clara-alder',
          full_name: 'Clara Alder',
          given_name: 'Clara',
          surname: 'Alder',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1850',
          death_edtf: '1920',
          portrait_url: null,
        },
      ],
      events: [
        ...places.map((pl, i) => ({
          id: `evt_a_${i}`,
          title: `Resided in ${pl.name}`,
          summary: `Recorded in ${pl.name}.`,
          event_kind: 'residence_anchor' as const,
          scope: 'family' as const,
          edtf_date: '1855',
          place_id: pl.id,
          participants: [{ person_id: 'per_a', role: 'head' }],
          sources: [{ source_id: 'src_1', confidence: 'high' as const }],
        })),
        {
          id: 'evt_b_0',
          title: 'Later stay in Town 1',
          summary: 'Recorded later.',
          event_kind: 'residence_anchor',
          scope: 'family',
          edtf_date: '1880',
          place_id: 'pl_0',
          participants: [{ person_id: 'per_a', role: 'head' }],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
      ],
      kinship: [],
    });

    const container = mountEl(
      <MemoryRouter initialEntries={['/places']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <PlacesIndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(container.textContent).toContain('1855–1880');
    expect(container.textContent).not.toContain('1855 – 1880');

    expect(container.querySelector('select[aria-label="Filter places by migration region"]')).toBeNull();
    expect(container.querySelector('nav[aria-label="Jump to places section"]')).toBeNull();
  });
});

describe('PlacePage Front Door header, URL state sync, Gantt hairlines, DMS coords, and Not Found CTA (#61)', () => {
  it('computes occupancy decade ticks and parses/serializes PlacePage scope & decade URL params', () => {
    expect(computeOccupancyDecadeTicks(1855, 1905)).toEqual([1860, 1870, 1880, 1890, 1900]);
    expect(computeOccupancyDecadeTicks(1780, 1960)).toEqual([
      1780, 1800, 1820, 1840, 1860, 1880, 1900, 1920, 1940, 1960,
    ]);
    expect(computeOccupancyDecadeTicks(1650, 1950)).toEqual([1650, 1700, 1750, 1800, 1850, 1900, 1950]);
    expect(computeOccupancyDecadeTicks(1900, 1900)).toEqual([]);

    expect(parsePlaceDetailSearchParams(new URLSearchParams('?scope=radius15&decade=1860'))).toEqual({
      scope: 'radius15',
      decade: '1860',
    });
    expect(parsePlaceDetailSearchParams(new URLSearchParams('?scope=bogus&decade=abc'))).toEqual({
      scope: 'exact',
      decade: 'all',
    });
    expect(
      buildPlaceDetailSearchParams(new URLSearchParams('?scope=radius15&decade=1860'), {
        scope: 'exact',
        decade: 'all',
      }).toString()
    ).toBe('');
    expect(
      buildPlaceDetailSearchParams(new URLSearchParams(), {
        scope: 'county',
        decade: '1870',
      }).toString()
    ).toBe('scope=county&decade=1870');
  });

  it('renders breadcrumb, NBSP + DMS Front Door summary, URL-synced scope/decade toggles, Gantt hairlines, and Search CTA on Not Found', () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Synthetic Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
    });
    const { bundle } = compileArchive({
      siteConfig,
      mode: 'public',
      places: [
        makePlace({
          id: 'pl_springfield',
          slug: 'springfield',
          name: 'Springfield',
          lat: 39.78,
          lng: -89.65,
          summary: `Lincoln's home from 1837-1861... near 39°46'48"N, 89°39'00"W`,
        }),
      ],
      sources: [{ id: 'src_1', citation: '1860 Census', source_type: 'census', has_primary_source: true }],
      people: [
        {
          id: 'per_a',
          slug: 'clara-alder',
          full_name: 'Clara Alder',
          given_name: 'Clara',
          surname: 'Alder',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1835',
          death_edtf: '1905',
          portrait_url: null,
        },
      ],
      events: [
        {
          id: 'evt_1850',
          title: 'Early stay',
          summary: 'Lived in Springfield.',
          event_kind: 'residence_anchor',
          scope: 'family',
          edtf_date: '1850',
          place_id: 'pl_springfield',
          participants: [{ person_id: 'per_a', role: 'head' }],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
        {
          id: 'evt_1880',
          title: 'Later stay',
          summary: 'Still in Springfield.',
          event_kind: 'residence_anchor',
          scope: 'family',
          edtf_date: '1880',
          place_id: 'pl_springfield',
          participants: [{ person_id: 'per_a', role: 'head' }],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
      ],
      kinship: [],
    });

    const pageEl = mountEl(
      <MemoryRouter initialEntries={['/place/springfield']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <UrlReadout />
          <Routes>
            <Route path="/place/:slug" element={<PlacePage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const breadcrumb = pageEl.querySelector('nav[aria-label="Breadcrumb"]');
    expect(breadcrumb).not.toBeNull();
    expect(breadcrumb?.textContent).toContain('Places');
    expect(breadcrumb?.textContent).toContain('Springfield');

    expect(pageEl.textContent).toContain('1\u00A0relative · 1850–1880');
    expect(pageEl.textContent).toContain(`39°46'48"N, 89°39'00"W`);
    expect(pageEl.textContent).toContain(`Lincoln’s home from 1837 to 1861… near 39°46'48"N, 89°39'00"W`);
    expect(pageEl.textContent).not.toContain('1850 — 1880');

    const radiusBtn = [...pageEl.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === '15-Mile Radius'
    );
    act(() => {
      radiusBtn?.click();
    });
    expect(pageEl.querySelector('[data-testid="place-url"]')?.textContent).toBe(
      '/place/springfield?scope=radius15'
    );

    const hairlines = pageEl.querySelectorAll('[class*="occupancy-decade-hairline"]');
    expect(hairlines.length).toBe(4);

    expect(pageEl.textContent).not.toContain('Local History');

    const notFoundEl = mountEl(
      <MemoryRouter initialEntries={['/place/missing-place']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <Routes>
            <Route path="/place/:slug" element={<PlacePage />} />
          </Routes>
          <GlobalSearchModal />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(notFoundEl.textContent).toContain('Place Not Found');
    const searchBtn = [...notFoundEl.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Search archive')
    );
    expect(searchBtn).not.toBeNull();
    act(() => {
      searchBtn?.click();
    });
    expect(notFoundEl.querySelector('dialog[aria-label="Search archive"]')).not.toBeNull();
  });
});

describe('LocalSurveyMap 360px label collision avoidance and >=24x24px SVG markers (#110)', () => {
  it('keeps center label, neighbor labels, and edge badges inside 360px padding and off the dashed 15-mile circle', () => {
    const center = makePlace({
      id: 'pl_center',
      slug: 'center',
      name: 'Springfield',
      lat: 39.78,
      lng: -89.65,
    });
    const cluster: Place[] = [
      center,
      makePlace({ id: 'pl_1', slug: 'p1', name: 'Chatham', lat: 39.68, lng: -89.7 }),
      makePlace({ id: 'pl_2', slug: 'p2', name: 'Riverton', lat: 39.84, lng: -89.54 }),
      makePlace({ id: 'pl_3', slug: 'p3', name: 'Pleasant Plains', lat: 39.87, lng: -89.92 }),
      makePlace({ id: 'pl_4', slug: 'p4', name: 'Williamsville', lat: 39.96, lng: -89.54 }),
      makePlace({ id: 'pl_far_n', slug: 'far-n', name: 'Bloomington', lat: 40.48, lng: -88.99 }),
    ];

    const width = 360;
    const height = 190;
    const cx = width / 2;
    const cy = height / 2;
    const radiusPx = Math.min((height - 20) * 0.44, (15 / 42) * ((height - 20) / 2));
    const compassBox: SurveyBox = { x1: width - 34, x2: width - 2, y1: 2, y2: 34 };

    const proj = projectAdaptiveSurveyPlaces({
      center,
      allPlaces: cluster,
      width,
      height,
      maxRadiusMiles: 42,
      highlightRadiusMiles: 15,
    });
    const edgeLayouts = computeEdgeBadgeLayouts({
      edgeIndicators: proj.edgeIndicators,
      width,
      height,
      fontSize: 9.5,
      compassBox,
    });
    for (const badge of edgeLayouts) {
      expect(badge.rectH).toBeGreaterThanOrEqual(24);
      expect(badge.rectW).toBeGreaterThanOrEqual(24);
      expect(badge.rectX).toBeGreaterThanOrEqual(10);
      expect(badge.rectX + badge.rectW).toBeLessThanOrEqual(width - 10);
    }

    const edgeBoxes = edgeLayouts.map((b) => b.box);
    const centerPlacement = computeCenterLabelPlacement({
      centerName: center.name,
      markers: proj.inBoundsMarkers,
      edgeBadgeBoxes: edgeBoxes,
      compassBox,
      cx,
      cy,
      width,
      height,
      compact: false,
      isNarrow: true,
      scopeMode: 'radius15',
      radiusPx,
    });
    expect(centerPlacement.box.x1).toBeGreaterThanOrEqual(12);
    expect(centerPlacement.box.x2).toBeLessThanOrEqual(width - 12);
    expect(centerPlacement.box.y1).toBeGreaterThanOrEqual(12);
    expect(centerPlacement.box.y2).toBeLessThanOrEqual(height - 12);
    expect(boxIntersectsCircleStroke(centerPlacement.box, cx, cy, radiusPx, 3.5)).toBe(false);

    const labels = computeSurveyLabelLayout({
      markers: proj.inBoundsMarkers,
      centerPlacement,
      edgeBadgeBoxes: edgeBoxes,
      compassBox,
      cx,
      cy,
      width,
      height,
      compact: false,
      isNarrow: true,
      scopeMode: 'radius15',
      radiusPx,
    });
    for (const placed of labels.values()) {
      expect(placed.box.x1).toBeGreaterThanOrEqual(12);
      expect(placed.box.x2).toBeLessThanOrEqual(width - 12);
      expect(placed.box.y1).toBeGreaterThanOrEqual(10);
      expect(placed.box.y2).toBeLessThanOrEqual(height - 10);
      expect(boxIntersectsCircleStroke(placed.box, cx, cy, radiusPx, 3.5)).toBe(false);
    }
  });

  it('renders >=24x24px interactive SVG hit circles, unlabeled Nearby links, and >=24px edge badge rects', () => {
    const center = makePlace({ id: 'pl_center', slug: 'center', name: 'Center', lat: 39.78, lng: -89.65 });
    const nearA = makePlace({ id: 'pl_a', slug: 'near-a', name: 'Riverton', lat: 39.84, lng: -89.54 });
    const nearAClose = makePlace({
      id: 'pl_a2',
      slug: 'near-a2',
      name: 'Spaulding',
      lat: 39.85,
      lng: -89.53,
    });
    const distant = makePlace({
      id: 'pl_dist',
      slug: 'distant-town',
      name: 'Bloomington',
      lat: 40.48,
      lng: -88.99,
    });

    const container = mountEl(
      <MemoryRouter initialEntries={['/place/center']}>
        <LocalSurveyMap
          center={center}
          allPlaces={[center, nearA, nearAClose, distant]}
          scopeMode="radius15"
        />
      </MemoryRouter>
    );

    const nearbyNav = container.querySelector('nav[aria-label^="Nearby places"]');
    expect(nearbyNav?.textContent).toContain('Spaulding');

    const interactivePins = [...container.querySelectorAll<SVGGElement>('.survey-neighbor-pin')];
    expect(interactivePins.length).toBeGreaterThanOrEqual(1);
    const centers: { x: number; y: number }[] = [];
    for (const pin of interactivePins) {
      const hitCircle = pin.querySelector<SVGCircleElement>('.survey-pin-hit-area');
      expect(hitCircle).not.toBeNull();
      expect(Number(hitCircle?.getAttribute('r'))).toBeGreaterThanOrEqual(12);
      centers.push({
        x: Number(hitCircle?.getAttribute('cx')),
        y: Number(hitCircle?.getAttribute('cy')),
      });
    }
    for (let i = 0; i < centers.length; i += 1) {
      const ci = centers[i];
      if (!ci) continue;
      for (let j = i + 1; j < centers.length; j += 1) {
        const cj = centers[j];
        if (!cj) continue;
        expect(Math.hypot(ci.x - cj.x, ci.y - cj.y)).toBeGreaterThanOrEqual(32);
      }
    }

    const edgeRect = container.querySelector<SVGRectElement>('.survey-edge-badge rect');
    expect(edgeRect).not.toBeNull();
    expect(Number(edgeRect?.getAttribute('height'))).toBeGreaterThanOrEqual(24);
  });
});

describe('Track 04 10/10 craft invariants: mobile >=12px SVG typography, ellipsis microcopy, and coordinate deduplication', () => {
  it('scales LocalSurveyMap SVG text >=12px and hit circles >=44px on narrow 360px mobile viewports', () => {
    const prevInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 360 });
    try {
      const center = makePlace({
        id: 'pl_center',
        slug: 'springfield',
        name: 'Springfield',
        lat: 39.78,
        lng: -89.65,
      });
      const near = makePlace({
        id: 'pl_salem',
        slug: 'new-salem',
        name: 'New Salem',
        lat: 39.97,
        lng: -89.85,
      });
      const distant = makePlace({
        id: 'pl_lex',
        slug: 'lexington',
        name: 'Lexington',
        lat: 38.04,
        lng: -84.5,
      });

      const container = mountEl(
        <MemoryRouter initialEntries={['/place/springfield']}>
          <LocalSurveyMap center={center} allPlaces={[center, near, distant]} scopeMode="radius15" />
        </MemoryRouter>
      );

      const svg = container.querySelector<SVGSVGElement>('.local-survey-svg');
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute('viewBox')).toBe('0 0 360 190');

      const cssWidthAt360 = 328;
      const effectiveScale = cssWidthAt360 / 360;
      const texts = [...(svg?.querySelectorAll<SVGTextElement>('text') ?? [])];
      expect(texts.length).toBeGreaterThanOrEqual(3);
      for (const t of texts) {
        const rawSize = Number(t.getAttribute('font-size'));
        expect(rawSize * effectiveScale).toBeGreaterThanOrEqual(12);
      }

      const compassN = texts.find((t) => t.textContent?.trim() === 'N');
      expect(compassN).toBeTruthy();
      const compassSize = Number(compassN?.getAttribute('font-size'));
      const compassY = Number(compassN?.getAttribute('y'));
      // Cap-height top (y - fontSize * 0.72) must clear arrowhead barbs at y = 2 by >= 3 SVG units
      expect(compassY - compassSize * 0.72).toBeGreaterThanOrEqual(5);

      const hitCircles = [...(svg?.querySelectorAll<SVGCircleElement>('.survey-pin-hit-area') ?? [])];
      expect(hitCircles.length).toBeGreaterThanOrEqual(1);
      for (const c of hitCircles) {
        const r = Number(c.getAttribute('r'));
        expect(r * 2 * effectiveScale).toBeGreaterThanOrEqual(44);
      }
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: prevInnerWidth,
      });
    }
  });

  it('uses Unicode ellipsis on Places search, hides duplicate toolbar Clear on empty results, and avoids duplicate DMS header coordinates on PlacePage', () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Synthetic Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
    });
    const { bundle } = compileArchive({
      siteConfig,
      mode: 'public',
      places: [
        makePlace({
          id: 'pl_springfield',
          slug: 'springfield',
          name: 'Springfield',
          lat: 39.78,
          lng: -89.65,
        }),
      ],
      sources: [{ id: 'src_1', citation: '1860 Census', source_type: 'census', has_primary_source: true }],
      people: [
        {
          id: 'per_a',
          slug: 'clara-alder',
          full_name: 'Clara Alder',
          given_name: 'Clara',
          surname: 'Alder',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1835',
          death_edtf: '1905',
          portrait_url: null,
        },
      ],
      events: [
        {
          id: 'evt_1860',
          title: 'Residence in Springfield',
          summary: 'Lived in Springfield.',
          event_kind: 'residence_anchor',
          scope: 'family',
          edtf_date: '1860',
          place_id: 'pl_springfield',
          participants: [{ person_id: 'per_a', role: 'head' }],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
      ],
      kinship: [],
    });

    const placesEl = mountEl(
      <MemoryRouter initialEntries={['/places?q=zzznomatch']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <PlacesIndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const searchInput = placesEl.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput?.placeholder).toContain('…');
    expect(searchInput?.placeholder).not.toContain('...');

    const clearButtons = [...placesEl.querySelectorAll<HTMLButtonElement>('button')].filter((b) =>
      /clear/i.test(b.textContent ?? '')
    );
    expect(clearButtons.map((b) => b.textContent?.trim())).toEqual(['Clear filters']);

    const placeDetailEl = mountEl(
      <MemoryRouter initialEntries={['/place/springfield']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <Routes>
            <Route path="/place/:slug" element={<PlacePage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const summaryLine = placeDetailEl.querySelector('[class*="place-front-door-summary"]');
    expect(summaryLine?.textContent).toBe('1\u00A0relative · 1860–1870');
    expect(placeDetailEl.querySelector('[class*="local-survey-coords"]')?.textContent).toBe(
      `39°46'48"N, 89°39'00"W`
    );
  });
});

describe('Mobile polish #04: survey map county/ring/pin clearance, occupancy boundary tick, and mobile CSS contracts', () => {
  it('avoids 15-mi radius ring, county dashed rect edges, and 6px neighbor pin halos on 360px mobile for Springfield, New Salem, and Macon Co.', () => {
    const springfield = makePlace({
      id: 'pl_springfield',
      slug: 'springfield',
      name: 'Springfield',
      lat: 39.7817,
      lng: -89.6501,
    });
    const newSalem = makePlace({
      id: 'pl_new_salem',
      slug: 'new-salem',
      name: 'New Salem',
      lat: 39.9756,
      lng: -89.8475,
    });
    const maconCounty = makePlace({
      id: 'pl_macon',
      slug: 'macon-county',
      name: 'Macon County',
      lat: 39.8576,
      lng: -88.9614,
    });
    const places = [springfield, newSalem, maconCounty];

    const width = 360;
    const height = 190;
    const cx = width / 2;
    const cy = height / 2;
    const compassBox: SurveyBox = { x1: width - 34, x2: width - 2, y1: 2, y2: 34 };

    for (const scopeMode of ['radius15', 'county'] as const) {
      const maxRadiusMiles = scopeMode === 'county' ? 65 : 42;
      const highlightRadiusMiles = scopeMode === 'county' ? 35 : 15;
      const proj = projectAdaptiveSurveyPlaces({
        center: springfield,
        allPlaces: places,
        width,
        height,
        maxRadiusMiles,
        highlightRadiusMiles,
      });
      const usableH = height - 20;
      const radiusPx = Math.min(
        usableH * 0.44,
        (highlightRadiusMiles / Math.max(1, proj.effectiveMaxRadiusMiles)) * (usableH / 2)
      );
      const edgeLayouts = computeEdgeBadgeLayouts({
        edgeIndicators: proj.edgeIndicators,
        width,
        height,
        fontSize: 13.6,
        compassBox,
      });
      const edgeBoxes = edgeLayouts.map((b) => b.box);
      const centerPlacement = computeCenterLabelPlacement({
        centerName: springfield.name,
        markers: proj.inBoundsMarkers,
        edgeBadgeBoxes: edgeBoxes,
        compassBox,
        cx,
        cy,
        width,
        height,
        compact: false,
        isNarrow: true,
        scopeMode,
        radiusPx,
        fontSize: 14.5,
      });
      const labels = computeSurveyLabelLayout({
        markers: proj.inBoundsMarkers,
        centerPlacement,
        edgeBadgeBoxes: edgeBoxes,
        compassBox,
        cx,
        cy,
        width,
        height,
        compact: false,
        isNarrow: true,
        scopeMode,
        radiusPx,
        fontSize: 13.6,
      });

      if (scopeMode === 'radius15') {
        expect(boxIntersectsCircleStroke(centerPlacement.box, cx, cy, radiusPx, 3.5)).toBe(false);
        for (const placed of labels.values()) {
          expect(boxIntersectsCircleStroke(placed.box, cx, cy, radiusPx, 3.5)).toBe(false);
        }
      } else {
        const rx1 = cx - radiusPx * 1.45;
        const rx2 = cx + radiusPx * 1.45;
        const ry1 = cy - radiusPx;
        const ry2 = cy + radiusPx;
        const rectEdges: SurveyBox[] = [
          { x1: rx1 - 3, x2: rx2 + 3, y1: ry1 - 3, y2: ry1 + 3 },
          { x1: rx1 - 3, x2: rx2 + 3, y1: ry2 - 3, y2: ry2 + 3 },
          { x1: rx1 - 3, x2: rx1 + 3, y1: ry1 - 3, y2: ry2 + 3 },
          { x1: rx2 - 3, x2: rx2 + 3, y1: ry1 - 3, y2: ry2 + 3 },
        ];
        expect(rectEdges.some((edge) => boxesOverlap(centerPlacement.box, edge))).toBe(false);
        for (const placed of labels.values()) {
          expect(rectEdges.some((edge) => boxesOverlap(placed.box, edge))).toBe(false);
        }
      }

      for (const m of proj.inBoundsMarkers) {
        const pinHalo: SurveyBox = { x1: m.x - 10.5, x2: m.x + 10.5, y1: m.y - 10.5, y2: m.y + 10.5 };
        expect(boxesOverlap(centerPlacement.box, pinHalo)).toBe(false);
      }
    }
  });

  it('renders a muted start-year boundary tick when minYear precedes the first decade tick by >5 years with spacing guard', () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Synthetic Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
    });
    const buildPage = (startYear: string, endYear: string) => {
      const { bundle } = compileArchive({
        siteConfig,
        mode: 'public',
        places: [makePlace({ id: 'pl_salem', slug: 'new-salem', name: 'New Salem' })],
        sources: [{ id: 'src_1', citation: '1840 Census', source_type: 'census', has_primary_source: true }],
        people: [
          {
            id: 'per_a',
            slug: 'abraham-alder',
            full_name: 'Abraham Alder',
            given_name: 'Abraham',
            surname: 'Alder',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'ancestor',
            birth_edtf: '1809',
            death_edtf: '1865',
            portrait_url: null,
          },
        ],
        events: [
          {
            id: 'evt_start',
            title: 'Arrived',
            summary: 'Arrived in New Salem.',
            event_kind: 'residence_anchor',
            scope: 'family',
            edtf_date: startYear,
            place_id: 'pl_salem',
            participants: [{ person_id: 'per_a', role: 'head' }],
            sources: [{ source_id: 'src_1', confidence: 'high' }],
          },
          {
            id: 'evt_end',
            title: 'Departed',
            summary: 'Departed New Salem.',
            event_kind: 'residence_anchor',
            scope: 'family',
            edtf_date: endYear,
            place_id: 'pl_salem',
            participants: [{ person_id: 'per_a', role: 'head' }],
            sources: [{ source_id: 'src_1', confidence: 'high' }],
          },
        ],
        kinship: [],
      });

      return mountEl(
        <MemoryRouter initialEntries={['/place/new-salem']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
            <Routes>
              <Route path="/place/:slug" element={<PlacePage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
    };

    // Narrow span (1831-1861): 1840 is at 30% (>= 18%) and 1840 - 1831 = 9 > 5 -> boundary tick shown
    const narrowEl = buildPage('1831', '1861');
    const narrowTicks = [...narrowEl.querySelectorAll('[class*="occupancy-axis-tick"]')].map((n) =>
      n.textContent?.trim()
    );
    expect(narrowTicks).toEqual(['1831', '1840', '1850', '1860']);
    expect(narrowEl.querySelector('[class*="tick-boundary"]')?.textContent?.trim()).toBe('1831');

    // Wide span (1831-1931): 1840 is at 9% (< 18%) -> boundary tick suppressed to prevent collision
    const wideEl = buildPage('1831', '1931');
    const wideTicks = [...wideEl.querySelectorAll('[class*="occupancy-axis-tick"]')].map((n) =>
      n.textContent?.trim()
    );
    expect(wideTicks).not.toContain('1831');
    expect(wideTicks[0]).toBe('1840');
  });

  it('enforces mobile touch target, single-row horizontal strip, and dark mode contrast CSS contracts', () => {
    const placesCss = readFileSync(resolve(UI_SRC, 'pages/PlacesIndexPage.module.css'), 'utf8');
    const surveyCss = readFileSync(resolve(UI_SRC, 'components/LocalSurveyMap.module.css'), 'utf8');
    const placePageCss = readFileSync(resolve(UI_SRC, 'pages/PlacePage.module.css'), 'utf8');

    expect(placesCss).toContain(':global(html[data-theme="dark"]) .places-view-btn:global(.is-active)');
    expect(placesCss).not.toContain('margin: -6px 0;');
    expect(placesCss).not.toContain('margin: -4px 0;');
    expect(placesCss).toContain('gap: 4px 14px;');
    expect(placesCss).toContain('var(--control-height-min-pointer)');

    expect(surveyCss).toContain(':global(html[data-theme="dark"]) .local-survey-nearby-link');
    expect(surveyCss).toContain('overflow-x: auto;');
    expect(surveyCss).toContain('scrollbar-width: none;');
    expect(surveyCss).toContain('flex-shrink: 0;');

    expect(placePageCss).toContain('min-width: var(--control-height-touch);');
    expect(placePageCss).toContain('.place-decade-bar {');
    expect(placePageCss).toContain('.occupancy-axis-tick:global(.tick-boundary)');

    const boundarySelector = '.occupancy-axis-tick:global(.tick-boundary)';
    const boundaryStart = placePageCss.indexOf(boundarySelector);
    expect(boundaryStart).toBeGreaterThan(-1);
    const openBrace = placePageCss.indexOf('{', boundaryStart);
    const closeBrace = placePageCss.indexOf('}', openBrace);
    expect(openBrace).toBeGreaterThan(boundaryStart);
    expect(closeBrace).toBeGreaterThan(openBrace);
    const boundaryBlock = placePageCss.slice(openBrace + 1, closeBrace);
    expect(boundaryBlock).toContain('font-style: italic;');
    const opacityMatch = /opacity\s*:\s*([^;]+);/i.exec(boundaryBlock);
    if (opacityMatch?.[1] !== undefined) {
      const rawOpacity = opacityMatch[1].trim();
      const parsedOpacity = rawOpacity.endsWith('%')
        ? Number.parseFloat(rawOpacity.slice(0, -1)) / 100
        : Number.parseFloat(rawOpacity);
      expect(parsedOpacity).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('Mobile polish R2-#04: county border hard rejection, anchored center label, leader perimeter clamping, proportional edge badge, and stacked Places toolbar', () => {
  it('keeps Springfield anchored inside the county rect and rejects county-border-piercing neighbor labels (falling back to Nearby strip)', () => {
    const springfield = makePlace({
      id: 'pl_springfield',
      slug: 'springfield',
      name: 'Springfield',
      lat: 39.7817,
      lng: -89.6501,
    });
    const newSalem = makePlace({
      id: 'pl_new_salem',
      slug: 'new-salem',
      name: 'New Salem',
      lat: 39.9756,
      lng: -89.8475,
    });
    const maconCounty = makePlace({
      id: 'pl_macon',
      slug: 'macon-county',
      name: 'Macon County',
      lat: 39.8576,
      lng: -88.9614,
    });
    const mtPleasant = makePlace({
      id: 'pl_mt_pleasant',
      slug: 'mount-pleasant',
      name: 'Mount Pleasant',
      lat: 40.9636,
      lng: -91.558,
    });

    const width = 360;
    const height = 190;
    const cx = width / 2;
    const cy = height / 2;
    const compassBox: SurveyBox = { x1: width - 34, x2: width - 2, y1: 2, y2: 34 };
    const proj = projectAdaptiveSurveyPlaces({
      center: springfield,
      allPlaces: [springfield, newSalem, maconCounty, mtPleasant],
      width,
      height,
      maxRadiusMiles: 65,
      highlightRadiusMiles: 35,
    });
    const usableH = height - 20;
    const radiusPx = Math.min(
      usableH * 0.44,
      (35 / Math.max(1, proj.effectiveMaxRadiusMiles)) * (usableH / 2)
    );
    const edgeLayouts = computeEdgeBadgeLayouts({
      edgeIndicators: proj.edgeIndicators,
      width,
      height,
      fontSize: 13.6,
      compassBox,
    });
    const edgeBoxes = edgeLayouts.map((b) => b.box);

    const centerPlacement = computeCenterLabelPlacement({
      centerName: springfield.name,
      markers: proj.inBoundsMarkers,
      edgeBadgeBoxes: edgeBoxes,
      compassBox,
      cx,
      cy,
      width,
      height,
      compact: false,
      isNarrow: true,
      scopeMode: 'county',
      radiusPx,
      fontSize: 14.5,
    });

    const countyRx1 = cx - radiusPx * 1.45;
    const countyRx2 = cx + radiusPx * 1.45;
    const countyRy1 = cy - radiusPx;
    const countyRy2 = cy + radiusPx;
    // Center label stays anchored inside the county rectangle near the center dot
    expect(centerPlacement.box.x1).toBeGreaterThan(countyRx1);
    expect(centerPlacement.box.x2).toBeLessThan(countyRx2);
    expect(centerPlacement.box.y1).toBeGreaterThan(countyRy1);
    expect(centerPlacement.box.y2).toBeLessThan(countyRy2);
    expect(Math.abs(centerPlacement.titleY - cy)).toBeLessThanOrEqual(26);

    const labels = computeSurveyLabelLayout({
      markers: proj.inBoundsMarkers,
      centerPlacement,
      edgeBadgeBoxes: edgeBoxes,
      compassBox,
      cx,
      cy,
      width,
      height,
      compact: false,
      isNarrow: true,
      scopeMode: 'county',
      radiusPx,
      fontSize: 13.6,
    });

    for (const placed of labels.values()) {
      expect(boxIntersectsRectStroke(placed.box, countyRx1, countyRy1, countyRx2, countyRy2, 4)).toBe(false);
    }

    // Proportional UI width produces a noticeably tighter pill than monospace estimation and centers textX
    const mtBadge = edgeLayouts.find((b) => b.indicator.place.id === 'pl_mt_pleasant');
    expect(mtBadge).toBeDefined();
    if (mtBadge) {
      expect(mtBadge.rectW).toBe(estimateUiTextWidth(mtBadge.text, 13.6));
      expect(mtBadge.rectW).toBeLessThan(estimateMonoTextWidth(mtBadge.text, 13.6));
      expect(mtBadge.textX).toBeCloseTo(mtBadge.rectX + mtBadge.rectW / 2, 1);
    }
  });

  it('clamps leader-line endpoints onto the nearest label box perimeter offset outward by 3px without piercing the box', () => {
    const box: SurveyBox = { x1: 100, x2: 200, y1: 30, y2: 46 };
    // Marker directly below label box -> terminates 3px below bottom edge
    const fromBelow = computeLeaderEndpoint(150, 80, box, 3);
    expect(fromBelow).toEqual({ x2: 150, y2: 49 });
    expect(boxIntersectsSegment(box, 150, 80, fromBelow.x2, fromBelow.y2)).toBe(false);

    // Marker directly left of label box -> terminates 3px left of left edge
    const fromLeft = computeLeaderEndpoint(70, 38, box, 3);
    expect(fromLeft).toEqual({ x2: 97, y2: 38 });
    expect(boxIntersectsSegment(box, 70, 38, fromLeft.x2, fromLeft.y2)).toBe(false);

    // Diagonal marker -> terminates 3px outward from nearest corner without intersecting box
    const fromDiag = computeLeaderEndpoint(80, 66, box, 3);
    expect(boxIntersectsSegment(box, 80, 66, fromDiag.x2, fromDiag.y2)).toBe(false);
    expect(Math.hypot(fromDiag.x2 - 100, fromDiag.y2 - 46)).toBeCloseTo(3, 0);
  });

  it('centers edge badge text with text-anchor=middle and stacks Places mobile search & region select full-width', () => {
    const placesCss = readFileSync(resolve(UI_SRC, 'pages/PlacesIndexPage.module.css'), 'utf8');
    expect(placesCss).toContain('grid-template-columns: minmax(0, 1fr);');
    expect(placesCss).not.toContain('grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);');

    const center = makePlace({
      id: 'pl_center',
      slug: 'center',
      name: 'Springfield',
      lat: 39.78,
      lng: -89.65,
    });
    const near = makePlace({
      id: 'pl_new_salem',
      slug: 'new-salem',
      name: 'New Salem',
      lat: 39.9756,
      lng: -89.8475,
    });
    const distant = makePlace({
      id: 'pl_mt_pleasant',
      slug: 'mount-pleasant',
      name: 'Mount Pleasant',
      lat: 40.9636,
      lng: -91.558,
    });
    const container = mountEl(
      <MemoryRouter initialEntries={['/place/center']}>
        <LocalSurveyMap center={center} allPlaces={[center, near, distant]} scopeMode="county" />
      </MemoryRouter>
    );
    const badgeText = container.querySelector<SVGTextElement>('.survey-edge-badge text');
    expect(badgeText).not.toBeNull();
    expect(badgeText?.getAttribute('text-anchor')).toBe('middle');
  });
});

describe('PlacePage inline utility Share, docked scope bar, compact pronunciation, and wiki capability gating', () => {
  it('renders SharePageButton inline in .place-utility-actions without .wiki-action-bar, docks scope controls in .place-survey-stage, and renders compact inline pronunciation on static archives', () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Synthetic Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
    });
    const { bundle } = compileArchive({
      siteConfig,
      mode: 'public',
      places: [
        makePlace({
          id: 'pl_springfield',
          slug: 'springfield',
          name: 'Springfield',
          full_name: 'Springfield, Sangamon County, Illinois, USA',
          lat: 39.78,
          lng: -89.65,
          pronunciation: {
            phonetic: 'SPRING-feeld',
            ipa: '/ˈsprɪŋ.fiːld/',
            language: 'en-US',
          },
        }),
      ],
      sources: [{ id: 'src_1', citation: '1860 Census', source_type: 'census', has_primary_source: true }],
      people: [
        {
          id: 'per_a',
          slug: 'clara-alder',
          full_name: 'Clara Alder',
          given_name: 'Clara',
          surname: 'Alder',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1835',
          death_edtf: '1905',
          portrait_url: null,
        },
      ],
      events: [
        {
          id: 'evt_1850',
          title: 'Residence',
          summary: 'Lived in Springfield.',
          event_kind: 'residence_anchor',
          scope: 'family',
          edtf_date: '1850',
          place_id: 'pl_springfield',
          participants: [{ person_id: 'per_a', role: 'head' }],
          sources: [{ source_id: 'src_1', confidence: 'high' }],
        },
      ],
      kinship: [],
    });

    const pageEl = mountEl(
      <MemoryRouter initialEntries={['/place/springfield']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <Routes>
            <Route path="/place/:slug" element={<PlacePage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(pageEl.querySelector('[class*="wiki-action-bar"]')).toBeNull();

    const utilityActions = pageEl.querySelector('[class*="place-utility-actions"]');
    expect(utilityActions).not.toBeNull();
    const shareBtn = utilityActions?.querySelector('[data-testid="share-page-btn"]');
    expect(shareBtn).not.toBeNull();
    expect(shareBtn?.getAttribute('aria-label')).toBe('Share Springfield, Sangamon County, Illinois, USA');

    const headerTop = pageEl.querySelector('[class*="place-header-top"]');
    expect(headerTop?.querySelector('[class*="place-scope-bar"]')).toBeNull();
    const surveyStage = pageEl.querySelector('[class*="place-survey-stage"]');
    expect(surveyStage).not.toBeNull();
    const dockedScopeBar = surveyStage?.querySelector('[class*="place-scope-bar"]');
    expect(dockedScopeBar).not.toBeNull();
    const mapSvg = surveyStage?.querySelector('.local-survey-svg');
    expect(mapSvg).not.toBeNull();
    expect(
      dockedScopeBar &&
        mapSvg &&
        Boolean(dockedScopeBar.compareDocumentPosition(mapSvg) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);

    const headerMeta = pageEl.querySelector('[class*="place-header-meta"]');
    expect(headerMeta).not.toBeNull();
    expect(headerMeta?.querySelector('[class*="place-front-door-summary"]')).not.toBeNull();
    const pronBadge = headerMeta?.querySelector('[class*="pronunciation-badge"]');
    expect(pronBadge).not.toBeNull();
    expect(pronBadge?.className).toContain('is-compact');
  });

  it('suppresses the inline header Share button and renders WikiActionBar when wiki capabilities are enabled', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Synthetic Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
    });
    const { bundle } = compileArchive({
      siteConfig,
      mode: 'public',
      places: [
        makePlace({
          id: 'pl_springfield',
          slug: 'springfield',
          name: 'Springfield',
          full_name: 'Springfield, Sangamon County, Illinois, USA',
          lat: 39.78,
          lng: -89.65,
        }),
      ],
      sources: [],
      people: [],
      events: [],
      kinship: [],
    });

    const pageEl = mountEl(
      <MemoryRouter initialEntries={['/place/springfield']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={bundle}
          capabilities={{ canEdit: true, hasRevisionHistory: true, hasTalk: true, canUploadMedia: false }}
        >
          <Routes>
            <Route path="/place/:slug" element={<PlacePage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const utilityActions = pageEl.querySelector('[class*="place-utility-actions"]');
    expect(utilityActions).not.toBeNull();
    expect(utilityActions?.querySelector('[data-testid="share-page-btn"]')).toBeNull();

    for (let i = 0; i < 20 && !pageEl.querySelector('[class*="wiki-action-bar"]'); i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });
    }
    const wikiBar = pageEl.querySelector('[class*="wiki-action-bar"]');
    expect(wikiBar).not.toBeNull();
    expect(wikiBar?.querySelector('[data-testid="share-page-btn"]')).not.toBeNull();
  });

  it('stacks mobile .place-header-top into breadcrumb, lead, and left-aligned utility actions matching DOM order', () => {
    const placePageCss = readFileSync(resolve(UI_SRC, 'pages/PlacePage.module.css'), 'utf8');
    const mobileIdx = placePageCss.lastIndexOf('@media (max-width: 768px)');
    expect(mobileIdx).toBeGreaterThan(-1);
    const mobileCss = placePageCss.slice(mobileIdx);

    const readRule = (source: string, selector: string): string => {
      const start = source.indexOf(selector);
      expect(start).toBeGreaterThan(-1);
      const open = source.indexOf('{', start);
      const close = source.indexOf('}', open);
      expect(open).toBeGreaterThan(start);
      expect(close).toBeGreaterThan(open);
      return source.slice(open + 1, close);
    };

    const headerTopRule = readRule(mobileCss, '.place-header-top {');
    expect(headerTopRule).toContain('grid-template-columns: minmax(0, 1fr);');
    expect(headerTopRule).toMatch(/"breadcrumb"\s+"lead"\s+"actions"/);
    expect(headerTopRule).toContain('align-items: start;');
    expect(headerTopRule).toContain('gap: 4px 0;');

    const utilityActionsRule = readRule(mobileCss, '.place-header-top .place-utility-actions {');
    expect(utilityActionsRule).toContain('justify-self: stretch;');
    expect(utilityActionsRule).toContain('justify-content: flex-start;');
    expect(utilityActionsRule).toContain('flex-wrap: wrap;');
    expect(utilityActionsRule).toContain('gap: 4px 12px;');

    const utilityControlsRule = readRule(mobileCss, '.place-header-top .place-utility-actions a,');
    expect(utilityControlsRule).toContain('min-height: var(--control-height-touch);');

    // Verify rendered DOM order matches the stacked mobile visual order: breadcrumb -> lead -> actions
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Synthetic Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
    });
    const { bundle } = compileArchive({
      siteConfig,
      mode: 'public',
      places: [
        makePlace({
          id: 'pl_longford',
          slug: 'county-longford-ireland',
          name: 'County Longford',
          full_name: 'County Longford, Ireland',
          lat: 53.7275,
          lng: -7.7931,
        }),
      ],
      sources: [],
      people: [],
      events: [],
      kinship: [],
    });

    const pageEl = mountEl(
      <MemoryRouter initialEntries={['/place/county-longford-ireland']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <Routes>
            <Route path="/place/:slug" element={<PlacePage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const headerTop = pageEl.querySelector('[class*="place-header-top"]');
    const breadcrumb = headerTop?.querySelector('nav[class*="place-breadcrumb"]');
    const lead = headerTop?.querySelector('[class*="place-header-lead"]');
    const utilityActions = headerTop?.querySelector('[class*="place-utility-actions"]');
    expect(breadcrumb).not.toBeNull();
    expect(lead).not.toBeNull();
    expect(utilityActions).not.toBeNull();
    expect(
      Boolean(
        breadcrumb && lead && breadcrumb.compareDocumentPosition(lead) & Node.DOCUMENT_POSITION_FOLLOWING
      )
    ).toBe(true);
    expect(
      Boolean(
        lead &&
          utilityActions &&
          lead.compareDocumentPosition(utilityActions) & Node.DOCUMENT_POSITION_FOLLOWING
      )
    ).toBe(true);
  });

  it('measures LocalSurveyMap width from ResizeObserver contentRect without synchronous mount getBoundingClientRect', () => {
    const origResizeObserver = globalThis.ResizeObserver;
    let observerCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = MockResizeObserver;
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    try {
      const center = makePlace({
        id: 'pl_center',
        slug: 'springfield-il',
        name: 'Springfield',
        lat: 39.78,
        lng: -89.65,
      });
      const el = mountEl(
        <MemoryRouter>
          <LocalSurveyMap center={center} allPlaces={[center]} />
        </MemoryRouter>
      );
      expect(rectSpy).not.toHaveBeenCalled();
      const wrap = el.querySelector<HTMLDivElement>('[class*="local-survey-wrap"]');
      expect(wrap).not.toBeNull();
      act(() => {
        observerCallback?.(
          [{ contentRect: { width: 340 } } as unknown as ResizeObserverEntry],
          {} as ResizeObserver
        );
      });
      expect(el.querySelector('svg.local-survey-svg')?.getAttribute('viewBox')).toBe('0 0 360 190');
    } finally {
      rectSpy.mockRestore();
      globalThis.ResizeObserver = origResizeObserver;
    }
  });
});
