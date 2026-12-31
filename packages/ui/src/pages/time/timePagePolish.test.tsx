/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, computeTimeSnapshot, isPersonAliveInYear, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import {
  buildTimeSearchParams,
  computeArchiveYearDensity,
  computeRangeValueFromPointer,
  filterTimeSnapshotByCategory,
  formatArchivalProse,
  formatCountWithUnit,
  formatGeographicCoordinates,
  formatUsNumber,
  formatYearSpan,
  parseTimeSearchParams,
} from '../../lib/timeFormatting.js';
import { TimePage } from '../TimePage.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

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
  vi.restoreAllMocks();
});

const TimeHistoryHarness: React.FC = () => {
  const loc = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="time-url">{`${loc.pathname}${loc.search}`}</output>
      <button
        type="button"
        data-testid="time-back"
        onClick={() => {
          navigate(-1);
        }}
      >
        Back
      </button>
    </>
  );
};

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Timeline',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_TIME_TEST',
  },
  anchorYears: [
    { year: 1850, label: '1850' },
    { year: 1880, label: '1880' },
  ],
  migrationEras: [
    { id: 'east', label: 'Eastern Seaboard', minLng: -78, maxLng: -68 },
    { id: 'midwest', label: 'Great Lakes & Midwest', minLng: -92, maxLng: -80 },
  ],
});

const { bundle: TIME_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  places: [
    {
      id: 'pl_albany',
      slug: 'albany',
      name: 'Albany',
      full_name: 'Albany, New York, USA',
      place_type: 'town',
      parent_id: null,
      lat: 42.65,
      lng: -73.75,
    },
    {
      id: 'pl_springfield',
      slug: 'springfield',
      name: 'Springfield',
      full_name: 'Springfield, Sangamon County, Illinois, USA',
      place_type: 'town',
      parent_id: null,
      lat: 39.78,
      lng: -89.65,
    },
  ],
  sources: [
    { id: 'src_1', citation: '1880 Federal Census', source_type: 'census', has_primary_source: true },
  ],
  people: [
    {
      id: 'per_1',
      slug: 'henry-alder',
      full_name: 'Henry Alder',
      given_name: 'Henry',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1830',
      death_edtf: '1905',
      portrait_url: null,
    },
    {
      id: 'per_2',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1835',
      death_edtf: '1910',
      portrait_url: null,
    },
  ],
  events: [
    {
      id: 'evt_1850',
      title: 'Marriage in Albany',
      summary: `Married at St. Peter's Church in 1850-1851...`,
      event_kind: 'point_event',
      scope: 'family',
      edtf_date: '1850',
      place_id: 'pl_albany',
      participants: [
        { person_id: 'per_1', role: 'groom' },
        { person_id: 'per_2', role: 'bride' },
      ],
      sources: [{ source_id: 'src_1', confidence: 'high' }],
    },
    {
      id: 'evt_1880_east',
      title: "Albany clerk's entry",
      summary: `"Recorded" in '80 register near 42°39'00"N, 73°45'00"W.`,
      event_kind: 'point_event',
      scope: 'personal',
      edtf_date: '1880',
      place_id: 'pl_albany',
      participants: [{ person_id: 'per_1', role: 'principal' }],
      sources: [{ source_id: 'src_1', confidence: 'high' }],
    },
    {
      id: 'evt_1880_midwest',
      title: 'Residence in Springfield',
      summary: 'Settled on homestead.',
      event_kind: 'residence_anchor',
      scope: 'family',
      edtf_date: '1880',
      place_id: 'pl_springfield',
      participants: [{ person_id: 'per_2', role: 'head' }],
      sources: [{ source_id: 'src_1', confidence: 'high' }],
    },
    {
      id: 'evt_1880_local',
      title: "Winter storm of '80",
      summary: 'Heavy snow across Sangamon County...',
      event_kind: 'point_event',
      scope: 'local',
      edtf_date: '1880',
      place_id: 'pl_springfield',
      participants: [],
      sources: [],
    },
    {
      id: 'evt_1880_world',
      title: "Edison's lamp patent",
      summary: 'Incandescent patent granted in 1879-1880...',
      event_kind: 'point_event',
      scope: 'national',
      edtf_date: '1880',
      place_id: null,
      participants: [],
      sources: [],
    },
  ],
  kinship: [],
});

describe('timeFormatting typography, coordinates, pointer range math, and snapshot filtering', () => {
  it('formats NBSP counts, year spans, straight-prime coordinates, curly prose, and pointer scrubbing', () => {
    expect(formatCountWithUnit(1, 'event')).toBe('1\u00A0event');
    expect(formatCountWithUnit(12, 'event')).toBe('12\u00A0events');
    expect(formatCountWithUnit(12345, 'event')).toBe('12,345\u00A0events');
    expect(formatCountWithUnit(Number.NaN, 'person', 'people')).toBe('0\u00A0people');
    for (const sample of [0, -0, 1, -1, 999, -999, 1000, -1000, 1234567, -1234567, 1234.5]) {
      expect(formatUsNumber(sample)).toBe(sample.toLocaleString('en-US'));
    }
    expect(formatUsNumber(Number.POSITIVE_INFINITY)).toBe('0');

    expect(formatYearSpan(null, undefined, 'Undated')).toBe('Undated');
    expect(formatYearSpan(null, 1880)).toBe('1880');
    expect(formatYearSpan(1880, null)).toBe('1880');
    expect(formatYearSpan(1880, 1880)).toBe('1880');
    expect(formatYearSpan(1850, 1880)).toBe('1850–1880');

    expect(formatGeographicCoordinates(39.78, -89.65, 'decimal')).toBe('39.78°N, 89.65°W');
    expect(formatGeographicCoordinates(-33.8688, 151.2093, 'decimal')).toBe('33.87°S, 151.21°E');
    expect(formatGeographicCoordinates(39.78, -89.65, 'dms')).toBe(`39°46'48"N, 89°39'00"W`);
    expect(formatGeographicCoordinates(Number.NaN, Number.POSITIVE_INFINITY, 'dms')).toBe(
      `0°00'00"N, 0°00'00"E`
    );

    expect(formatArchivalProse('')).toBe('');
    const formatted = formatArchivalProse(
      `St. Andrew's "Old Parish" '49... 1861-1865 at 39°46'48"N, 89°39'00"W and 'quiet' lane.`
    );
    expect(formatted).toBe(
      `St. Andrew’s “Old Parish” ’49… 1861–1865 at 39°46'48"N, 89°39'00"W and ‘quiet’ lane.`
    );

    expect(
      computeRangeValueFromPointer({ clientX: 50, trackLeft: 0, trackWidth: 0, min: 0, max: 10 })
    ).toBeNull();
    expect(computeRangeValueFromPointer({ clientX: 50, trackLeft: 0, trackWidth: 100, min: 5, max: 5 })).toBe(
      5
    );
    expect(
      computeRangeValueFromPointer({
        clientX: 108,
        trackLeft: 100,
        trackWidth: 216,
        min: 1600,
        max: 2000,
        step: 10,
        thumbSizePx: 16,
      })
    ).toBe(1600);
    expect(
      computeRangeValueFromPointer({
        clientX: 308,
        trackLeft: 100,
        trackWidth: 216,
        min: 1600,
        max: 2000,
        step: 10,
        thumbSizePx: 16,
      })
    ).toBe(2000);

    // Memoized density returns identical array reference on repeat calls
    expect(computeArchiveYearDensity(TIME_BUNDLE, 1800, 1900)).toBe(
      computeArchiveYearDensity(TIME_BUNDLE, 1800, 1900)
    );

    const validEras = new Set(['east', 'midwest']);
    expect(
      parseTimeSearchParams(new URLSearchParams('?year=1880&category=cited&era=midwest'), validEras)
    ).toEqual({ year: 1880, category: 'cited', era: 'midwest' });
    expect(
      parseTimeSearchParams(new URLSearchParams('?year=bad&category=nope&era=unknown'), validEras)
    ).toEqual({ year: null, category: 'all', era: 'all' });
    expect(buildTimeSearchParams({ year: 1880, category: 'all', era: 'all' }).toString()).toBe('year=1880');
    expect(buildTimeSearchParams({ year: 1880, category: 'context', era: 'midwest' }).toString()).toBe(
      'year=1880&category=context&era=midwest'
    );

    const placesById = new Map(TIME_BUNDLE.places.map((p) => [p.id, p]));
    const eventsById = new Map(TIME_BUNDLE.events.map((e) => [e.id, e]));
    const snap1880 = computeTimeSnapshot(TIME_BUNDLE, 1880, placesById);
    expect(
      filterTimeSnapshotByCategory({
        snapshot: snap1880,
        category: 'context',
        era: 'all',
        eventsById,
        placesById,
        migrationEras: SITE_CONFIG.migrationEras,
      }).lanes.map((l) => l.place.slug)
    ).toEqual(['springfield']);
    expect(
      filterTimeSnapshotByCategory({
        snapshot: snap1880,
        category: 'residence',
        era: 'midwest',
        eventsById,
        placesById,
        migrationEras: SITE_CONFIG.migrationEras,
      }).lanes.map((l) => l.place.slug)
    ).toEqual(['springfield']);
  });

  it('computes archive year density with exact parity to isPersonAliveInYear across all branches and edge cases', () => {
    const { bundle: baseBundle } = compileArchive({
      siteConfig: SITE_CONFIG,
      mode: 'public',
      people: [
        {
          id: 'per_both',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'primary',
          birth_edtf: '1820',
          death_edtf: '1880',
          portrait_url: null,
        },
        {
          id: 'per_birth_only',
          slug: 'zhang-wei',
          full_name: 'Zhang Wei',
          given_name: 'Zhang',
          surname: 'Wei',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'primary',
          birth_edtf: '1845',
          death_edtf: '',
          portrait_url: null,
        },
        {
          id: 'per_death_only',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'extended',
          birth_edtf: '',
          death_edtf: '1890',
          portrait_url: null,
        },
        {
          id: 'per_undated_ev',
          slug: 'casey-cedar',
          full_name: 'Casey Cedar',
          given_name: 'Casey',
          surname: 'Cedar',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'extended',
          birth_edtf: '',
          death_edtf: '',
          portrait_url: null,
        },
        {
          id: 'per_undated_none',
          slug: 'robin-reed',
          full_name: 'Robin Reed',
          given_name: 'Robin',
          surname: 'Reed',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'extended',
          birth_edtf: '',
          death_edtf: '',
          portrait_url: null,
        },
        {
          id: 'per_redacted',
          slug: 'living-person',
          full_name: 'Living',
          given_name: '',
          surname: '',
          alt_names: [],
          sex: 'U',
          is_living: true,
          lineage_group: 'extended',
          birth_edtf: '1860',
          death_edtf: '',
          portrait_url: null,
        },
        {
          id: 'per_outside',
          slug: 'pat-pine',
          full_name: 'Pat Pine',
          given_name: 'Pat',
          surname: 'Pine',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'extended',
          birth_edtf: '1700',
          death_edtf: '1750',
          portrait_url: null,
        },
        {
          id: 'per_inverted',
          slug: 'morgan-moss',
          full_name: 'Morgan Moss',
          given_name: 'Morgan',
          surname: 'Moss',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'extended',
          birth_edtf: '1875',
          death_edtf: '1855',
          portrait_url: null,
        },
      ],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      events: [
        {
          id: 'ev_undated_1',
          title: 'Record for Casey Cedar',
          summary: '',
          category: 'life_milestone',
          event_kind: 'point_event',
          scope: 'personal',
          edtf_date: '1850',
          place_id: null,
          participants: [{ person_id: 'per_undated_ev', role: 'principal' }],
          sources: [],
        },
        {
          id: 'ev_undated_2',
          title: 'Family record for Casey Cedar',
          summary: '',
          category: 'residence',
          event_kind: 'point_event',
          scope: 'family',
          edtf_date: '1862',
          place_id: null,
          participants: [
            { person_id: 'per_undated_ev', role: 'principal' },
            { person_id: 'per_both', role: 'witness' },
          ],
          sources: [],
        },
        {
          id: 'ev_national_ignored',
          title: 'National event',
          summary: '',
          category: 'historical_context',
          event_kind: 'point_event',
          scope: 'national',
          edtf_date: '1862',
          place_id: null,
          participants: [],
          sources: [],
        },
        {
          id: 'ev_out_of_range',
          title: 'Earlier personal event',
          summary: '',
          category: 'life_milestone',
          event_kind: 'point_event',
          scope: 'personal',
          edtf_date: '1798',
          place_id: null,
          participants: [{ person_id: 'per_outside', role: 'principal' }],
          sources: [],
        },
      ],
      kinship: [],
    });

    const density = computeArchiveYearDensity(baseBundle, 1800, 1935);
    expect(density).toHaveLength(136);

    const eventYearsByPerson = new Map<string, number[]>();
    const expectedEventCounts = new Map<number, number>();
    for (const ev of baseBundle.events) {
      if (ev.year === null || (ev.scope !== 'personal' && ev.scope !== 'family')) {
        continue;
      }
      if (ev.year >= 1800 && ev.year <= 1935) {
        expectedEventCounts.set(ev.year, (expectedEventCounts.get(ev.year) ?? 0) + 1);
      }
      for (const pt of ev.participants) {
        const list = eventYearsByPerson.get(pt.person_id) ?? [];
        list.push(ev.year);
        eventYearsByPerson.set(pt.person_id, list);
      }
    }

    for (const point of density) {
      let expectedAlive = 0;
      for (const person of baseBundle.people) {
        if (isPersonAliveInYear(person, point.year, eventYearsByPerson.get(person.id))) {
          expectedAlive += 1;
        }
      }
      expect(point.aliveCount).toBe(expectedAlive);
      expect(point.eventCount).toBe(expectedEventCounts.get(point.year) ?? 0);
    }

    // Reversed bounds reuse the same canonical cache key and reference
    expect(computeArchiveYearDensity(baseBundle, 1935, 1800)).toBe(density);

    // Single-year range (minYear === maxYear) stays in bounds and matches parity
    const singleYear = computeArchiveYearDensity(baseBundle, 1862, 1862);
    expect(singleYear).toEqual([density.find((pt) => pt.year === 1862)]);
    expect(computeArchiveYearDensity(baseBundle, 1862, 1862)).toBe(singleYear);

    // Non-finite, NaN, floating-point, and oversized bounds return [] cleanly instead of throwing RangeError
    expect(computeArchiveYearDensity(baseBundle, Number.NaN, 1900)).toEqual([]);
    expect(computeArchiveYearDensity(baseBundle, 1800, Number.NaN)).toEqual([]);
    expect(computeArchiveYearDensity(baseBundle, Number.NEGATIVE_INFINITY, 1900)).toEqual([]);
    expect(computeArchiveYearDensity(baseBundle, 1800, Number.POSITIVE_INFINITY)).toEqual([]);
    expect(computeArchiveYearDensity(baseBundle, 1800.5, 1900)).toEqual([]);
    expect(computeArchiveYearDensity(baseBundle, 1800, 1900.25)).toEqual([]);
    expect(computeArchiveYearDensity(baseBundle, -1_000_000, 1_000_000)).toEqual([]);
  });

  it('syncs TimePage year/category/era with URL history (Back/Forward), scrubs off-axis, and resets empty filters', () => {
    const container = mountEl(
      <MemoryRouter initialEntries={['/time?year=1880']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TIME_BUNDLE}>
          <TimeHistoryHarness />
          <TimePage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(container.textContent).toContain('2\u00A0located · 2\u00A0places');
    expect(container.textContent).toContain('age\u00A050');
    // Curly typography applied to world & local dispatches while preserving coordinates
    expect(container.textContent).toContain('Edison’s lamp patent');
    expect(container.textContent).toContain('Winter storm of ’80');
    expect(container.textContent).toContain(`42°39'00"N, 73°45'00"W`);

    // Filter by Local history (?category=context) -> narrows to Springfield (which has local weather)
    const contextBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Local history'
    );
    act(() => {
      contextBtn?.click();
    });
    expect(container.querySelector('[data-testid="time-url"]')?.textContent).toBe(
      '/time?year=1880&category=context'
    );
    expect(container.querySelectorAll('article').length).toBe(1);

    // Filter by Eastern Seaboard era (?era=east) while Local news is active -> 0 lanes -> Reset timeline filters CTA
    const eraSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Filter timeline by migration era"]'
    );
    expect(eraSelect).not.toBeNull();
    act(() => {
      if (eraSelect) {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        setter?.call(eraSelect, 'east');
        eraSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(container.querySelector('[data-testid="time-url"]')?.textContent).toBe(
      '/time?year=1880&category=context&era=east'
    );
    const resetBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Reset timeline filters'
    );
    expect(resetBtn).toBeDefined();
    act(() => {
      resetBtn?.click();
    });
    expect(container.querySelector('[data-testid="time-url"]')?.textContent).toBe('/time?year=1880');
    expect(container.querySelectorAll('article').length).toBe(2);

    // Jump to 1850 milestone anchor -> pushes /time?year=1850; Back button returns reactively to 1880!
    const anchor1850 = [
      ...container.querySelectorAll<HTMLButtonElement>('button[class*="time-anchor-btn"]'),
    ].find((b) => b.textContent?.includes('1850'));
    act(() => {
      anchor1850?.click();
    });
    expect(container.querySelector('[data-testid="time-url"]')?.textContent).toBe('/time?year=1850');
    expect(container.querySelector('h1')?.textContent).toContain('1850');

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="time-back"]')?.click();
    });
    expect(container.querySelector('[data-testid="time-url"]')?.textContent).toBe('/time?year=1880');
    expect(container.querySelector('h1')?.textContent).toContain('1880');

    // Off-axis pointer-capture scrubbing on range slider
    const slider = container.querySelector<HTMLInputElement>('input[type="range"]');
    expect(slider).not.toBeNull();
    if (slider) {
      vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
        left: 100,
        top: 200,
        width: 400,
        height: 44,
        right: 500,
        bottom: 244,
        x: 100,
        y: 200,
        toJSON: () => ({}),
      });
      const captureSpy = vi.fn();
      const releaseSpy = vi.fn();
      slider.setPointerCapture = captureSpy;
      slider.releasePointerCapture = releaseSpy;
      slider.hasPointerCapture = () => true;

      act(() => {
        slider.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, clientX: 300, clientY: 220 })
        );
      });
      expect(captureSpy).toHaveBeenCalledWith(3);

      // Drift off-axis vertically (clientY: -120) while scrubbing horizontally to left bound (rAF-coalesced)
      const rafQueue: FrameRequestCallback[] = [];
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      });
      const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
      try {
        act(() => {
          slider.dispatchEvent(
            new PointerEvent('pointermove', { bubbles: true, pointerId: 3, clientX: 150, clientY: -60 })
          );
          slider.dispatchEvent(
            new PointerEvent('pointermove', { bubbles: true, pointerId: 3, clientX: 105, clientY: -120 })
          );
        });
        expect(rafSpy).toHaveBeenCalledTimes(1);
        act(() => {
          while (rafQueue.length > 0) {
            rafQueue.shift()?.(16);
          }
        });
        expect(container.querySelector('h1')?.textContent).toContain('1600');

        act(() => {
          slider.dispatchEvent(
            new PointerEvent('pointerup', { bubbles: true, pointerId: 3, clientX: 105, clientY: -120 })
          );
        });
        expect(releaseSpy).toHaveBeenCalledWith(3);

        // Mismatched pointerId is ignored; pointerup flushes pending rAF; pointercancel discards pending rAF
        act(() => {
          slider.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, pointerId: 4, clientX: 105, clientY: 220 })
          );
          slider.dispatchEvent(
            new PointerEvent('pointermove', { bubbles: true, pointerId: 99, clientX: 300, clientY: 220 })
          );
          slider.dispatchEvent(
            new PointerEvent('pointerup', { bubbles: true, pointerId: 99, clientX: 300, clientY: 220 })
          );
          slider.dispatchEvent(
            new PointerEvent('pointermove', { bubbles: true, pointerId: 4, clientX: 480, clientY: 220 })
          );
          slider.dispatchEvent(
            new PointerEvent('pointercancel', { bubbles: true, pointerId: 4, clientX: 480, clientY: 220 })
          );
        });
        expect(cancelSpy).toHaveBeenCalled();

        // Fast 1-frame drag flushes pending move synchronously on pointerup before rAF runs
        act(() => {
          slider.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, pointerId: 5, clientX: 105, clientY: 220 })
          );
          slider.dispatchEvent(
            new PointerEvent('pointermove', { bubbles: true, pointerId: 5, clientX: 300, clientY: 220 })
          );
          slider.dispatchEvent(
            new PointerEvent('pointerup', { bubbles: true, pointerId: 5, clientX: 300, clientY: 220 })
          );
        });
        expect(container.querySelector('h1')?.textContent).not.toContain('1600');
      } finally {
        rafSpy.mockRestore();
        cancelSpy.mockRestore();
      }
    }
  });
});

describe('TimePage mobile milestone sheet dialog and category filter pills', () => {
  it('opens and closes the mobile milestone year sheet dialog with live year readout, filter caption, and all five category filter pills', () => {
    const container = mountEl(
      <MemoryRouter initialEntries={['/time?year=1880']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TIME_BUNDLE}>
          <TimePage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const jumpBtn = container.querySelector<HTMLButtonElement>('[aria-controls="time-anchor-sheet"]');
    expect(jumpBtn).not.toBeNull();
    expect(jumpBtn?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      jumpBtn?.click();
    });

    const dialog = container.querySelector<HTMLElement>('#time-anchor-sheet[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-modal')).toBe('true');

    // Live year readout inside the mobile sheet header
    const sheetReadout = dialog?.querySelector<HTMLElement>(
      '[class*="time-sheet-header"] [aria-live="polite"]'
    );
    expect(sheetReadout?.textContent?.trim()).toBe('1880');

    // Filter records micro-label above category pills
    const filterCaption = dialog?.querySelector<HTMLElement>('[class*="time-filter-caption"]');
    expect(filterCaption?.textContent?.trim()).toBe('Filter records');

    const filterButtons = [
      ...(dialog?.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label="Filter timeline entries"] button'
      ) ?? []),
    ].map((b) => b.textContent?.trim());
    expect(filterButtons).toEqual(['All records', 'In 1880', 'Residences', 'Cited only', 'Local history']);

    const closeBtn = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Close'
    );
    expect(closeBtn).toBeDefined();
    act(() => {
      closeBtn?.click();
    });
    expect(jumpBtn?.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('TimePage mobile bottom sheet scroll lock, filter indicator, and lane title row', () => {
  it('locks and restores document and fixed-offset body scroll on mobile when opening/closing the year sheet and surfaces Filtered state on the dock trigger', () => {
    const prevInnerWidth = window.innerWidth;
    const prevScrollY = window.scrollY;
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true, writable: true });
    Object.defineProperty(window, 'scrollY', { value: 240, configurable: true, writable: true });
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    document.documentElement.style.overflow = '';
    document.body.style.overflow = '';
    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.left = '';
    document.body.style.right = '';
    document.body.style.width = '';

    try {
      const container = mountEl(
        <MemoryRouter initialEntries={['/time?year=1880']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TIME_BUNDLE}>
            <TimePage />
          </ArchiveProvider>
        </MemoryRouter>
      );

      const jumpBtn = container.querySelector<HTMLButtonElement>('[aria-controls="time-anchor-sheet"]');
      expect(jumpBtn).not.toBeNull();
      expect(jumpBtn?.textContent).not.toContain('Filtered');
      expect(document.documentElement.style.overflow).toBe('');
      expect(document.body.style.position).toBe('');

      act(() => {
        jumpBtn?.click();
      });
      expect(document.documentElement.style.overflow).toBe('hidden');
      expect(document.documentElement.style.overscrollBehavior).toBe('contain');
      expect(document.body.style.position).toBe('fixed');
      expect(document.body.style.top).toBe('-240px');
      expect(document.body.style.left).toBe('0px');
      expect(document.body.style.right).toBe('0px');
      expect(document.body.style.width).toBe('100%');

      // Activate a category filter and verify the dock trigger reflects active filter state
      const residencesBtn = [
        ...container.querySelectorAll<HTMLButtonElement>(
          '[role="group"][aria-label="Filter timeline entries"] button'
        ),
      ].find((b) => b.textContent?.trim() === 'Residences');
      act(() => {
        residencesBtn?.click();
      });
      expect(jumpBtn?.className).toContain('has-active-filter');
      expect(jumpBtn?.textContent).toContain('Filtered');

      // Closing the sheet restores document & body scroll lock and scroll offset
      const closeBtn = [...container.querySelectorAll<HTMLButtonElement>('#time-anchor-sheet button')].find(
        (b) => b.textContent?.trim() === 'Close'
      );
      act(() => {
        closeBtn?.click();
      });
      expect(document.documentElement.style.overflow).toBe('');
      expect(document.body.style.position).toBe('');
      expect(document.body.style.top).toBe('');
      expect(document.body.style.left).toBe('');
      expect(document.body.style.right).toBe('');
      expect(document.body.style.width).toBe('');
      expect(scrollToSpy).toHaveBeenCalledWith(0, 240);

      // Lane header pairs place heading and relative count in title row with full-width subtitle below
      const firstHeader = container.querySelector('[class*="time-lane-header"]');
      const titleRow = firstHeader?.querySelector('[class*="time-lane-title-row"]');
      expect(titleRow?.querySelector('h2[class*="time-lane-place"]')).not.toBeNull();
      expect(titleRow?.querySelector('[class*="time-lane-meta"]')).not.toBeNull();
      expect(firstHeader?.querySelector(':scope > [class*="time-lane-sub"]')).not.toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        value: prevInnerWidth,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(window, 'scrollY', {
        value: prevScrollY,
        configurable: true,
        writable: true,
      });
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
      document.body.style.position = '';
      document.body.style.top = '';
      document.body.style.left = '';
      document.body.style.right = '';
      document.body.style.width = '';
    }
  });

  it('decouples continuous slider scrubbing from per-tick URL writes and commits ?year= on pointer release', () => {
    const container = mountEl(
      <MemoryRouter initialEntries={['/time?year=1880']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TIME_BUNDLE}>
          <TimeHistoryHarness />
          <TimePage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const slider = container.querySelector<HTMLInputElement>('input[type="range"]');
    expect(slider).not.toBeNull();
    if (slider) {
      vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
        left: 100,
        top: 200,
        width: 400,
        height: 44,
        right: 500,
        bottom: 244,
        x: 100,
        y: 200,
        toJSON: () => ({}),
      });
      slider.setPointerCapture = vi.fn();
      slider.releasePointerCapture = vi.fn();
      slider.hasPointerCapture = () => true;

      act(() => {
        slider.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, pointerId: 9, clientX: 105, clientY: 220 })
        );
      });
      expect(container.querySelector('h1')?.textContent).toContain('1600');
      expect(container.querySelector('[data-testid="time-url"]')?.textContent).toBe('/time?year=1880');

      act(() => {
        slider.dispatchEvent(
          new PointerEvent('pointerup', { bubbles: true, pointerId: 9, clientX: 105, clientY: 220 })
        );
      });
      expect(container.querySelector('[data-testid="time-url"]')?.textContent).toBe('/time?year=1600');
    }
  });
});
