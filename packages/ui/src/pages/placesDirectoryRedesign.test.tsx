/** @vitest-environment jsdom */
import type { ArchiveBundle, MigrationEraConfig, Place, PlaceDirectoryEntry } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import {
  buildPlacesDirectorySearchParams,
  buildPlacesDirectorySections,
  classifyPlaceEraBand,
  computeRegionFilters,
  computeStageCounts,
  filterPlacesDirectory,
  getPlaceInitialLetter,
  PLACES_SECTION_INITIAL_VISIBLE,
  parsePlaceRegion,
  parsePlacesDirectorySearchParams,
  slicePlacesSection,
} from '../lib/placesDirectoryModel.js';
import { PlacesIndexPage } from './PlacesIndexPage.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makePlace(overrides: Partial<Place> & { id: string; slug: string; name: string }): Place {
  return {
    full_name: `${overrides.name}, Kent County, Michigan, United States`,
    place_type: 'town',
    parent_id: null,
    lat: 42.96,
    lng: -85.67,
    ...overrides,
  };
}

function makeEntry(
  place: Place,
  overrides: Partial<Omit<PlaceDirectoryEntry, 'place'>> = {}
): PlaceDirectoryEntry {
  return {
    place,
    stage: 'midwest',
    minYear: 1860,
    maxYear: 1890,
    eventCount: 2,
    people: [],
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

const LocationSpy: React.FC = () => {
  const loc = useLocation();
  return <output data-testid="places-url">{`${loc.pathname}${loc.search}`}</output>;
};

describe('placesDirectoryModel pure helpers (#78)', () => {
  it('parses Country/State/Province regions deterministically across US, European, single-part, and empty names', () => {
    expect(
      parsePlaceRegion({
        name: 'Alder Creek',
        full_name: 'Alder Creek, Kent County, Michigan, United States',
        place_type: 'town',
      })
    ).toEqual({
      key: 'region-united-states-michigan',
      heading: 'Michigan, United States',
      shortLabel: 'Michigan',
    });

    expect(
      parsePlaceRegion({
        name: 'Mercer',
        full_name: 'Mercer, Ohio, USA',
        place_type: 'town',
      })
    ).toEqual({
      key: 'region-united-states-ohio',
      heading: 'Ohio, United States',
      shortLabel: 'Ohio',
    });

    expect(
      parsePlaceRegion({
        name: 'Hingham',
        full_name: 'Hingham, Norfolk, England',
        place_type: 'town',
      })
    ).toEqual({
      key: 'region-england-norfolk',
      heading: 'Norfolk, England',
      shortLabel: 'Norfolk',
    });

    expect(
      parsePlaceRegion({
        name: 'Bramwell',
        full_name: 'Bramwell, Kent County, Michigan',
        place_type: 'town',
      })
    ).toEqual({
      key: 'region-michigan',
      heading: 'Michigan',
      shortLabel: 'Michigan',
    });

    expect(parsePlaceRegion({ name: 'England', full_name: 'England', place_type: 'country' })).toEqual({
      key: 'region-england',
      heading: 'England',
      shortLabel: 'England',
    });

    expect(
      parsePlaceRegion({ name: 'England', full_name: 'England, England', place_type: 'country' })
    ).toEqual({
      key: 'region-england',
      heading: 'England',
      shortLabel: 'England',
    });

    expect(parsePlaceRegion({ name: '???', full_name: '   ', place_type: 'town' })).toEqual({
      key: 'region-other',
      heading: 'Other Regions',
      shortLabel: 'Other',
    });

    expect(parsePlaceRegion({ name: '---', full_name: '---', place_type: 'town' }).key).toBe('region-other');
  });

  it('classifies era bands, initial letters, stage/region counts, filtering, section grouping, growth guard, and URL sync', () => {
    expect(classifyPlaceEraBand(null)).toBe('undated');
    expect(classifyPlaceEraBand(0)).toBe('undated');
    expect(classifyPlaceEraBand(1650)).toBe('before-1700');
    expect(classifyPlaceEraBand(1776)).toBe('1700s');
    expect(classifyPlaceEraBand(1832)).toBe('1800-1849');
    expect(classifyPlaceEraBand(1885)).toBe('1850-1899');
    expect(classifyPlaceEraBand(1920)).toBe('1900-plus');

    expect(getPlaceInitialLetter('Alder')).toBe('A');
    expect(getPlaceInitialLetter('Évreux')).toBe('E');
    expect(getPlaceInitialLetter('1st Ward')).toBe('#');
    expect(getPlaceInitialLetter('   ')).toBe('#');

    const eras: MigrationEraConfig[] = [
      { id: 'europe', label: 'European Roots', startYear: 1600, endYear: 1750, minLng: -10, maxLng: 20 },
      { id: 'midwest', label: 'Midwest Frontier', startYear: 1800, endYear: 1920, minLng: -95, maxLng: -80 },
    ];

    const entries: PlaceDirectoryEntry[] = [
      makeEntry(
        makePlace({
          id: 'pl_farm',
          slug: 'alder-farm',
          name: 'Alder Farm',
          full_name: 'Alder Farm, Kent County, Michigan, United States',
          place_type: 'homestead',
        }),
        { stage: 'midwest', minYear: 1865, maxYear: 1895 }
      ),
      makeEntry(
        makePlace({
          id: 'pl_county',
          slug: 'kent-county',
          name: 'Kent County',
          full_name: 'Kent County, Michigan, United States',
          place_type: 'county',
        }),
        { stage: 'midwest', minYear: 1850, maxYear: 1900 }
      ),
      makeEntry(
        makePlace({
          id: 'pl_old',
          slug: 'hingham',
          name: 'Hingham',
          full_name: 'Hingham, Norfolk, England',
          place_type: 'town',
        }),
        { stage: 'europe', minYear: 1640, maxYear: 1680 }
      ),
      makeEntry(
        makePlace({
          id: 'pl_undated',
          slug: '9th-district',
          name: '9th District',
          full_name: '9th District, Norfolk, England',
          place_type: 'town',
        }),
        { stage: '', minYear: null, maxYear: null }
      ),
    ];

    const counts = computeStageCounts(entries, eras);
    expect(counts).toMatchObject({ all: 4, europe: 1, midwest: 2 });

    const regions = computeRegionFilters(entries);
    expect(regions).toEqual([
      {
        id: 'region-united-states-michigan',
        heading: 'Michigan, United States',
        shortLabel: 'Michigan',
        count: 2,
      },
      {
        id: 'region-england-norfolk',
        heading: 'Norfolk, England',
        shortLabel: 'Norfolk',
        count: 2,
      },
    ]);

    expect(filterPlacesDirectory({ directory: entries, stage: 'midwest', query: '' })).toHaveLength(2);
    expect(
      filterPlacesDirectory({
        directory: entries,
        stage: 'all',
        region: 'region-england-norfolk',
        query: '',
      })
    ).toHaveLength(2);
    expect(filterPlacesDirectory({ directory: entries, stage: 'all', query: 'Hingham' })).toHaveLength(1);
    expect(filterPlacesDirectory({ directory: entries, stage: 'all', query: 'no-such-place' })).toHaveLength(
      0
    );

    expect(buildPlacesDirectorySections({ entries: [], view: 'region' })).toEqual([]);

    const regionSections = buildPlacesDirectorySections({ entries, view: 'region' });
    expect(regionSections.map((s) => s.heading)).toEqual(['Michigan, United States', 'Norfolk, England']);
    expect(regionSections[0]?.entries.map((e) => e.place.place_type)).toEqual(['county', 'homestead']);
    expect(regionSections[0]?.scentLink?.to).toBe('/map?era=midwest');

    const undatedOnlyRegion = buildPlacesDirectorySections({ entries: [entries[3]!], view: 'region' });
    expect(undatedOnlyRegion[0]?.scentLink?.to).toBe('/map');

    const eraSections = buildPlacesDirectorySections({ entries, view: 'era' });
    expect(eraSections.map((s) => s.shortLabel)).toEqual(['Before 1700', '1850–99', 'Undated']);
    expect(eraSections[0]?.scentLink?.to).toBe('/time?year=1665');
    expect(eraSections[2]?.scentLink?.to).toBe('/map');

    const azSections = buildPlacesDirectorySections({ entries, view: 'az' });
    expect(azSections.map((s) => s.heading)).toEqual(['A', 'H', 'K', '#']);
    expect(azSections[0]?.scentLink).toBeNull();

    const smallSlice = slicePlacesSection(entries, false);
    expect(smallSlice.isCapped).toBe(false);
    expect(smallSlice.visible).toHaveLength(4);

    const manyEntries = Array.from({ length: 28 }, (_, i) =>
      makeEntry(makePlace({ id: `p_${i}`, slug: `p-${i}`, name: `Place ${i}` }))
    );
    const capped = slicePlacesSection(manyEntries, false);
    expect(capped.isCapped).toBe(true);
    expect(capped.visible).toHaveLength(PLACES_SECTION_INITIAL_VISIBLE);
    expect(capped.hiddenCount).toBe(10);

    const expanded = slicePlacesSection(manyEntries, true);
    expect(expanded.isCapped).toBe(false);
    expect(expanded.visible).toHaveLength(28);

    // URL query sync (including region key and region short-slug resolution)
    const validStages = new Set(['all', 'europe', 'midwest']);
    const validRegions = new Set(['all', 'region-united-states-michigan', 'region-england-norfolk']);
    expect(
      parsePlacesDirectorySearchParams(new URLSearchParams('?view=era&stage=midwest&q=Kent'), validStages)
    ).toEqual({ view: 'era', stage: 'midwest', region: 'all', query: 'Kent' });
    expect(
      parsePlacesDirectorySearchParams(new URLSearchParams('?region=norfolk'), validStages, validRegions)
    ).toEqual({ view: 'region', stage: 'all', region: 'region-england-norfolk', query: '' });
    expect(
      parsePlacesDirectorySearchParams(
        new URLSearchParams('?region=region-united-states-michigan'),
        validStages,
        validRegions
      )
    ).toEqual({ view: 'region', stage: 'all', region: 'region-united-states-michigan', query: '' });
    expect(
      parsePlacesDirectorySearchParams(new URLSearchParams('?region=raw-unvalidated'), validStages)
    ).toEqual({ view: 'region', stage: 'all', region: 'raw-unvalidated', query: '' });
    expect(
      parsePlacesDirectorySearchParams(
        new URLSearchParams('?view=bogus&stage=nope&region=unknown'),
        validStages,
        validRegions
      )
    ).toEqual({ view: 'region', stage: 'all', region: 'all', query: '' });

    expect(buildPlacesDirectorySearchParams({ view: 'region', stage: 'all', query: '' }).toString()).toBe('');
    expect(
      buildPlacesDirectorySearchParams({
        view: 'region',
        stage: 'all',
        region: 'region-england-norfolk',
        query: '',
      }).toString()
    ).toBe('region=region-england-norfolk');
    expect(
      buildPlacesDirectorySearchParams({ view: 'az', stage: 'europe', query: 'Hingham' }).toString()
    ).toBe('view=az&stage=europe&q=Hingham');
  });
});

describe('PlacesIndexPage redesigned directory UI (#78)', () => {
  function buildLargeArchive(): {
    siteConfig: ReturnType<typeof parseKinloomConfig>;
    bundle: ArchiveBundle;
  } {
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        footerCredit: 'Alder Archive',
      },
      migrationEras: [
        { id: 'europe', label: 'European Roots', startYear: 1600, endYear: 1750, minLng: -10, maxLng: 20 },
        {
          id: 'midwest',
          label: 'Midwest Frontier',
          startYear: 1800,
          endYear: 1930,
          minLng: -95,
          maxLng: -80,
        },
      ],
    });

    const places: Place[] = [
      ...Array.from({ length: 26 }, (_, i) =>
        makePlace({
          id: `pl_mi_${i}`,
          slug: `alder-town-${i}`,
          name: `${String.fromCharCode(65 + (i % 26))}lder Town ${i + 1}`,
          full_name: `${String.fromCharCode(65 + (i % 26))}lder Town ${i + 1}, Kent County, Michigan, United States`,
          lat: 42.96,
          lng: -85.67,
        })
      ),
      makePlace({
        id: 'pl_uk_1',
        slug: 'hingham',
        name: 'Hingham',
        full_name: 'Hingham, Norfolk, England',
        lat: 52.58,
        lng: 0.98,
      }),
      makePlace({
        id: 'pl_uk_2',
        slug: 'norwich',
        name: 'Norwich',
        full_name: 'Norwich, Norfolk, England',
        lat: 52.63,
        lng: 1.29,
      }),
    ];

    const people = Array.from({ length: 10 }, (_, idx) => ({
      id: `per_${idx}`,
      slug: `alder-${idx}`,
      full_name: `Relative ${idx + 1} Alder`,
      given_name: `Relative${idx + 1}`,
      surname: 'Alder',
      alt_names: [],
      sex: 'M' as const,
      is_living: false,
      lineage_group: 'ancestor' as const,
      birth_edtf: '1835',
      death_edtf: '1902',
      portrait_url: null,
    }));

    const { bundle } = compileArchive({
      siteConfig,
      mode: 'public',
      places,
      sources: [{ id: 'src_1', citation: '1880 Census', source_type: 'census', has_primary_source: true }],
      people,
      events: places.map((pl, idx) => ({
        id: `evt_${idx}`,
        title: `Recorded at ${pl.name}`,
        summary: `Event in ${pl.name}`,
        event_kind: 'residence_anchor' as const,
        scope: 'family' as const,
        edtf_date: pl.id.startsWith('pl_uk') ? '1680' : '1870',
        place_id: pl.id,
        participants:
          idx === 0
            ? people.map((p) => ({ person_id: p.id, role: 'primary' }))
            : [{ person_id: 'per_0', role: 'primary' }],
        sources: [{ source_id: 'src_1', confidence: 'high' as const }],
      })),
      kinship: [],
    });

    return { siteConfig, bundle };
  }

  it('renders grouped sections, NBSP counts, spellCheck=false, region filter URL sync, view switcher, and Clear', () => {
    const { siteConfig, bundle } = buildLargeArchive();
    const container = mountEl(
      <MemoryRouter initialEntries={['/places']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <LocationSpy />
          <PlacesIndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    // Search input has spellCheck=false and NBSP counts render cleanly
    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput?.getAttribute('spellcheck')).toBe('false');
    expect(container.textContent).toContain('1\u00A0relative · 1\u00A0event');
    expect(container.textContent).toContain('+2\u00A0more →');

    // Sticky Jump Strip rendered because 28 > 25
    const jumpNav = container.querySelector('nav[aria-label="Jump to places section"]');
    expect(jumpNav).not.toBeNull();
    expect(jumpNav?.textContent).toContain('Norfolk');
    expect(jumpNav?.textContent).toContain('(2)');
    expect(jumpNav?.textContent).toContain('Michigan');
    expect(jumpNav?.textContent).toContain('(26)');

    // Region filter select is shown in By Region view and serializes ?region= to URL
    const regionSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Filter places by region"]'
    );
    expect(regionSelect).not.toBeNull();
    act(() => {
      if (regionSelect) {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        setter?.call(regionSelect, 'region-england-norfolk');
        regionSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(container.querySelector('[data-testid="places-url"]')?.textContent).toBe(
      '/places?region=region-england-norfolk'
    );
    expect(container.querySelectorAll('article').length).toBe(2);

    // Clear restores all 28 (2 + 18 capped) and resets URL cleanly to /places
    const clearRegionBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Clear'
    );
    act(() => {
      clearRegionBtn?.click();
    });
    expect(container.querySelector('[data-testid="places-url"]')?.textContent).toBe('/places');

    // Michigan section (26 places) capped at 18 with Show all 26 button
    const showAllBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Show all 26')
    );
    expect(showAllBtn).toBeDefined();
    expect(container.querySelectorAll('article').length).toBe(2 + 18);

    act(() => {
      showAllBtn?.click();
    });
    expect(container.querySelectorAll('article').length).toBe(28);

    // Switch to By Era -> updates URL ?view=era and hides Region select so taxonomies never stack
    const byEraBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'By Era'
    );
    act(() => {
      byEraBtn?.click();
    });
    expect(container.querySelector('[data-testid="places-url"]')?.textContent).toBe('/places?view=era');
    expect(container.querySelector('select[aria-label="Filter places by region"]')).toBeNull();
    expect(container.textContent).toContain('Before 1700');
    expect(container.textContent).toContain('Inspect in Time →');

    // Switch to A–Z -> updates URL ?view=az
    const azBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'A–Z'
    );
    act(() => {
      azBtn?.click();
    });
    expect(container.querySelector('[data-testid="places-url"]')?.textContent).toBe('/places?view=az');

    // Competing migration-stage dropdown remains absent; search filters and Clear resets cleanly
    expect(container.querySelector('select[aria-label="Filter places by migration region"]')).toBeNull();
    act(() => {
      if (searchInput) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(searchInput, 'Hingham');
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        searchInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    const clearBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Clear'
    );
    expect(clearBtn).toBeDefined();
    act(() => {
      clearBtn?.click();
    });
    expect(container.querySelector('[data-testid="places-url"]')?.textContent).toBe('/places?view=az');
    expect(container.querySelectorAll('article').length).toBe(28);
  });

  it('restores view, stage, region, and search query from URL search params on initial mount', () => {
    const { siteConfig, bundle } = buildLargeArchive();
    const container = mountEl(
      <MemoryRouter initialEntries={['/places?view=era&stage=europe&q=Hingham']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <LocationSpy />
          <PlacesIndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const byEraBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'By Era'
    );
    expect(byEraBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelectorAll('article').length).toBe(1);
    expect(container.textContent).toContain('Hingham');

    const eraChip = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Era:')
    );
    expect(eraChip).toBeDefined();
    act(() => {
      eraChip?.click();
    });
    expect(container.querySelector('[data-testid="places-url"]')?.textContent).not.toContain('stage=');

    const regionContainer = mountEl(
      <MemoryRouter initialEntries={['/places?region=norfolk']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <PlacesIndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(regionContainer.querySelectorAll('article').length).toBe(2);
  });

  it('decouples rapid Places filter typing from URL commits without dropping characters and settles ?q= after debounce', async () => {
    const { siteConfig, bundle } = buildLargeArchive();
    const container = mountEl(
      <MemoryRouter initialEntries={['/places']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <LocationSpy />
          <PlacesIndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

    for (const prefix of ['H', 'Hi', 'Hin', 'Hing', 'Hingh', 'Hingha', 'Hingham']) {
      act(() => {
        setter?.call(searchInput, prefix);
        searchInput?.dispatchEvent(new Event('input', { bubbles: true }));
        searchInput?.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }

    expect(searchInput?.value).toBe('Hingham');
    expect(container.querySelectorAll('article').length).toBe(1);
    expect(container.querySelector('[data-testid="places-url"]')?.textContent).toBe('/places');

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(container.querySelector('[data-testid="places-url"]')?.textContent).toBe('/places?q=Hingham');
  });
});
