/** @vitest-environment jsdom */
import type { ArchiveBundle, ArchiveDataSource, KinloomSiteConfig } from '@kinloom/core';
import * as core from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import type { KinloomUiPlugin } from '../../plugins/types.js';
import { PersonPage } from '../PersonPage.js';
import * as personPageSectionsModule from './PersonPageSections.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

const SITE_CONFIG: KinloomSiteConfig = core.parseKinloomConfig({
  site: {
    title: 'Person Radar Hook Test Archive',
    familyName: 'Alder',
    gedcomSourceName: 'PERSON_RADAR_TEST',
  },
  branches: [{ id: 'main', label: 'Main Line' }],
  lineageSections: [{ id: 'ancestors', title: 'Founding Ancestors', lineageGroups: ['ancestor'] }],
});

function buildPersonRadarBundle(): ArchiveBundle {
  const { bundle } = core.compileArchive({
    siteConfig: SITE_CONFIG,
    mode: 'public',
    places: [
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
        id: 'pl_jen',
        slug: 'jenison',
        name: 'Jenison',
        full_name: 'Jenison, Ottawa County, Michigan, USA',
        place_type: 'town',
        parent_id: null,
        lat: 42.91,
        lng: -85.79,
      },
    ],
    sources: [],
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
        branch: 'main',
        birth_edtf: '1855-03-14',
        death_edtf: '1932-11-02',
        portrait_url: null,
      },
      {
        id: 'per_henry_jr',
        slug: 'henry-alder-1885',
        full_name: 'Henry Alder (1885–1960)',
        given_name: 'Henry',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestor',
        branch: 'main',
        birth_edtf: '1885-04-10',
        death_edtf: '1960-08-20',
        portrait_url: null,
      },
      {
        id: 'per_henry_living',
        slug: 'henry-alder-living',
        full_name: 'Henry Alder',
        given_name: 'Henry',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: true,
        lineage_group: 'ancestor',
        branch: 'main',
        birth_edtf: '1995-01-01',
        death_edtf: '',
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
        branch: 'main',
        birth_edtf: '1858-07-22',
        death_edtf: '1938-04-09',
        portrait_url: null,
      },
      {
        id: 'per_arthur',
        slug: 'arthur-alder',
        full_name: 'Arthur Alder',
        given_name: 'Arthur',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestor',
        branch: 'main',
        birth_edtf: '1882-05-10',
        death_edtf: '1961-01-20',
        portrait_url: null,
      },
    ],
    events: [
      {
        id: 'evt_1878',
        title: 'Marriage of Henry and Clara',
        summary: 'Married in Hudsonville.',
        event_kind: 'point_event',
        scope: 'family',
        edtf_date: '1878-06-15',
        place_id: 'pl_hud',
        participants: [
          { person_id: 'per_henry', role: 'groom' },
          { person_id: 'per_clara', role: 'bride' },
        ],
        sources: [],
      },
      {
        id: 'evt_1895',
        title: 'Sawmill Expansion',
        summary: 'Expanded timber mill near Jenison.',
        event_kind: 'point_event',
        scope: 'family',
        edtf_date: '1895-09-12',
        place_id: 'pl_jen',
        participants: [
          { person_id: 'per_henry', role: 'owner' },
          { person_id: 'per_arthur', role: 'son' },
        ],
        sources: [],
      },
    ],
    kinship: [
      { from: 'per_henry', to: 'per_clara', relation: 'spouse' },
      { from: 'per_henry', to: 'per_arthur', relation: 'parent' },
    ],
    media: [],
    narratives: [],
  });
  return bundle;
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
  vi.restoreAllMocks();
});

describe('PersonPage radar and namesake memoization', () => {
  it('renders co-presence chips and namesake disambiguation without recomputing radar or rescanning people on activeEvent change', async () => {
    const rawBundle = buildPersonRadarBundle();
    let peopleFilterCalls = 0;
    const proxiedPeople = new Proxy(rawBundle.people, {
      get(target, prop, receiver) {
        if (prop === 'filter') {
          peopleFilterCalls += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const bundle: ArchiveBundle = { ...rawBundle, people: proxiedPeople };

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: '"v1"', notModified: false }),
      loadReadings: async () => ({ version: 1, event_page_map: {}, documents: {} }),
      loadMediaChecklist: async () => [],
    };

    const coPresenceSpy = vi.spyOn(core, 'computeCoPresenceForEvent');

    const container = mountEl(
      <MemoryRouter initialEntries={['/person/henry-alder']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} dataSource={dataSource}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Co-presence chips and deceased namesake disambiguation are rendered, living namesake is excluded
    expect(container.textContent).toContain('Clara Alder');
    expect(container.textContent).toContain('Arthur Alder');
    expect(container.textContent).toContain('Henry Alder (1885–1960)');
    expect(container.textContent).not.toContain('henry-alder-living');

    // Mount calls computeCoPresenceForEvent once per person event
    expect(coPresenceSpy).toHaveBeenCalledTimes(2);

    const coPresenceCallsAfterMount = coPresenceSpy.mock.calls.length;
    const peopleFilterCallsAfterMount = peopleFilterCalls;

    // Trigger an activeEvent change by clicking the second timeline event card (Sawmill Expansion)
    const sawmillHeading = Array.from(container.querySelectorAll('h3, h4, article, div, button')).find(
      (el) => el.textContent?.trim() === 'Sawmill Expansion'
    );
    expect(sawmillHeading).toBeTruthy();

    await act(async () => {
      sawmillHeading?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Zero additional computeCoPresenceForEvent calls and zero namesake rescans
    expect(coPresenceSpy).toHaveBeenCalledTimes(coPresenceCallsAfterMount);
    expect(peopleFilterCalls).toBe(peopleFilterCallsAfterMount);
  });

  it('returns no namesakes when the viewed person is living', async () => {
    const bundle = buildPersonRadarBundle();
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: '"v1"', notModified: false }),
      loadReadings: async () => ({ version: 1, event_page_map: {}, documents: {} }),
      loadMediaChecklist: async () => [],
    };

    const container = mountEl(
      <MemoryRouter initialEntries={['/person/henry-alder-living']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} dataSource={dataSource}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).not.toContain('Henry Alder (1885–1960)');
  });

  it('updates active MilestoneStoryCard on timeline scroll with zero PersonReadingSections re-renders', async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    let readingSectionRenders = 0;
    const probePlugin: KinloomUiPlugin = {
      id: 'timeline-render-probe',
      name: 'Timeline Render Probe',
      slots: {
        personRelated: () => {
          readingSectionRenders += 1;
          return null;
        },
      },
    };

    const readingSectionsSpy = vi.spyOn(personPageSectionsModule, 'PersonReadingSections');
    const bundle = buildPersonRadarBundle();
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: '"v1"', notModified: false }),
      loadReadings: async () => ({ version: 1, event_page_map: {}, documents: {} }),
      loadMediaChecklist: async () => [],
    };

    const container = mountEl(
      <MemoryRouter initialEntries={['/person/henry-alder']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} dataSource={dataSource} plugins={[probePlugin]}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const firstCard = container.querySelector<HTMLElement>('article[data-event-id="evt_1878"]');
    const secondCard = container.querySelector<HTMLElement>('article[data-event-id="evt_1895"]');
    expect(firstCard).not.toBeNull();
    expect(secondCard).not.toBeNull();
    expect(firstCard?.querySelector('button')?.getAttribute('aria-pressed')).toBe('true');
    expect(secondCard?.querySelector('button')?.getAttribute('aria-pressed')).toBe('false');

    if (firstCard) {
      firstCard.getBoundingClientRect = () => ({
        x: 0,
        y: -300,
        top: -300,
        bottom: -50,
        left: 0,
        right: 500,
        width: 500,
        height: 250,
        toJSON: () => ({}),
      });
    }
    if (secondCard) {
      secondCard.getBoundingClientRect = () => ({
        x: 0,
        y: 120,
        top: 120,
        bottom: 420,
        left: 0,
        right: 500,
        width: 500,
        height: 300,
        toJSON: () => ({}),
      });
    }

    const rendersBeforeScroll = readingSectionRenders;
    readingSectionsSpy.mockClear();

    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true });
    Object.defineProperty(window, 'scrollY', { value: 260, configurable: true });
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 2000, configurable: true });

    await act(async () => {
      window.dispatchEvent(new Event('scroll'));
      while (rafCallbacks.length > 0) {
        rafCallbacks.shift()?.(16);
      }
      await Promise.resolve();
    });

    expect(firstCard?.querySelector('button')?.getAttribute('aria-pressed')).toBe('false');
    expect(secondCard?.querySelector('button')?.getAttribute('aria-pressed')).toBe('true');
    expect(readingSectionRenders).toBe(rendersBeforeScroll);
    expect(readingSectionsSpy).toHaveBeenCalledTimes(0);

    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  });
});
