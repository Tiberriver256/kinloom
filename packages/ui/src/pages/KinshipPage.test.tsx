import type { ArchiveBundle, KinloomSiteConfig, Person, Place } from '@kinloom/core';
import * as kinloomCore from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { KinshipPage } from './KinshipPage.js';
import * as kinshipResultSectionModule from './kinship/KinshipResultSection.js';
import * as kinshipSelectorCardModule from './kinship/KinshipSelectorCard.js';
import * as kinshipPageHelpers from './kinship/kinshipPageHelpers.js';

(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

const mountedRoots: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
  while (mountedRoots.length > 0) {
    const entry = mountedRoots.pop();
    if (!entry) break;
    act(() => {
      entry.root.unmount();
    });
    entry.container.remove();
  }
  vi.restoreAllMocks();
});

function mountElement(element: React.ReactElement): HTMLElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.push({ root, container });
  act(() => {
    root.render(element);
  });
  return container;
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function setSelectValue(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function makePerson(overrides: Partial<Person> & { id: string; full_name: string }): Person {
  const parts = overrides.full_name.trim().split(/\s+/);
  return {
    slug: overrides.slug ?? overrides.id,
    given_name: overrides.given_name ?? parts[0] ?? '',
    surname: overrides.surname ?? (parts.length > 1 ? (parts.at(-1) ?? '') : ''),
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: overrides.birth_year ? String(overrides.birth_year) : '',
    death_edtf: overrides.death_year ? String(overrides.death_year) : '',
    portrait_url: null,
    birth_year: null,
    death_year: null,
    event_count: 1,
    media_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

const LocationHarness: React.FC = () => {
  const loc = useLocation();
  const navigate = useNavigate();
  return (
    <div>
      <output data-testid="kinship-location">{`${loc.pathname}${loc.search}`}</output>
      <button
        type="button"
        data-testid="nav-back"
        onClick={() => {
          void navigate(-1);
        }}
      >
        Back
      </button>
    </div>
  );
};

describe('KinshipPage URL persistence, relative filter, and edge states', () => {
  it('persists ?from= & ?to= in URL across select, Swap, Example chips, Back navigation, V-topology MRCA, same-person, and unconnected pairs', () => {
    const place: Place = {
      id: 'pl_spg',
      slug: 'springfield',
      name: 'Springfield',
      full_name: 'Springfield, Illinois',
      place_type: 'town',
      parent_id: null,
      lat: 39.8,
      lng: -89.65,
      historical_names: [],
      summary: '',
    };

    const corePeople: Person[] = [
      makePerson({
        id: 'per_thomas',
        slug: 'thomas-lincoln',
        full_name: 'Thomas Lincoln (1778-1851)',
        birth_year: 1778,
        death_year: 1851,
      }),
      makePerson({
        id: 'per_abraham',
        slug: 'abraham-lincoln',
        full_name: 'Abraham Lincoln',
        alt_names: ['Honest Abe'],
        birth_year: 1809,
        death_year: 1865,
      }),
      makePerson({
        id: 'per_sarah',
        slug: 'sarah-lincoln',
        full_name: 'Sarah Lincoln',
        birth_year: 1807,
        death_year: 1828,
      }),
      makePerson({
        id: 'per_robert',
        slug: 'robert-lincoln',
        full_name: 'Robert Todd Lincoln',
        birth_year: 1843,
        death_year: 1926,
      }),
      makePerson({
        id: 'per_mary',
        slug: 'mary-todd',
        full_name: 'Mary Todd',
        birth_year: 1818,
        death_year: 1882,
      }),
      makePerson({
        id: 'per_unconnected',
        slug: 'john-outsider',
        full_name: 'John Outsider',
        birth_year: 1830,
        death_year: 1901,
      }),
    ];

    const extraPeople: Person[] = Array.from({ length: 10 }, (_, idx) =>
      makePerson({
        id: `per_extra_${idx}`,
        slug: `cousin-${idx + 1}`,
        full_name: `Cousin ${idx + 1} Hanks`,
        birth_year: 1790 + idx,
        death_year: 1860 + idx,
      })
    );

    const siteConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Lincoln Archive',
        familyName: 'Lincoln',
        gedcomSourceName: 'LINCOLN',
      },
      featuredKinshipPairs: [
        {
          label: 'Thomas <-> Abraham',
          fromId: 'thomas-lincoln',
          toId: 'abraham-lincoln',
          note: 'Father and son',
        },
        {
          label: 'Abraham <-> Mary',
          fromId: 'abraham-lincoln',
          toId: 'mary-todd',
        },
      ],
    });

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: corePeople.length + extraPeople.length,
          living_redacted: 0,
          events: 1,
          residence_spans: 0,
          places: 1,
          sources: 0,
        },
      },
      people: [...corePeople, ...extraPeople],
      places: [place],
      events: [
        {
          id: 'ev_1',
          title: 'Law practice',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'career',
          edtf_date: '1844',
          display_date: '1844',
          year: 1844,
          time_min: 1844,
          time_max: 1844,
          place_id: 'pl_spg',
          summary: '',
          participants: [
            { person_id: 'per_abraham', role: 'principal' },
            { person_id: 'per_mary', role: 'spouse' },
          ],
          sources: [],
        },
      ],
      residence_spans: [],
      place_ancestors: {},
      sources: [],
      kinship: [
        { from: 'per_thomas', to: 'per_abraham', relation: 'parent' },
        { from: 'per_abraham', to: 'per_thomas', relation: 'child' },
        { from: 'per_thomas', to: 'per_sarah', relation: 'parent' },
        { from: 'per_sarah', to: 'per_thomas', relation: 'child' },
        { from: 'per_abraham', to: 'per_robert', relation: 'parent' },
        { from: 'per_robert', to: 'per_abraham', relation: 'child' },
        { from: 'per_abraham', to: 'per_mary', relation: 'spouse' },
        { from: 'per_mary', to: 'per_abraham', relation: 'spouse' },
      ],
      narratives: [],
      media: [],
    };

    const container = mountElement(
      <MemoryRouter initialEntries={['/kinship']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <KinshipPage />
          <LocationHarness />
        </ArchiveProvider>
      </MemoryRouter>
    );

    // Root uses page-shell for layout parity
    expect(container.firstElementChild?.className).toContain('page-shell');

    // Sparkline aligns flush with axis years and uses legible dark-mode opacities
    const sparklineSvg = container.querySelector('svg[class*="kinship-overlap-sparkline"]');
    expect(sparklineSvg?.getAttribute('preserveAspectRatio')).toBe('none');
    const sparklineLines = [...(sparklineSvg?.querySelectorAll('line') ?? [])];
    expect(sparklineLines.length).toBeGreaterThan(0);
    expect(sparklineLines.every((line) => line.getAttribute('vector-effect') === 'non-scaling-stroke')).toBe(
      true
    );
    const sparklineRects = [...(sparklineSvg?.querySelectorAll('rect') ?? [])];
    expect(sparklineRects.some((r) => r.getAttribute('fill-opacity') === '0.36')).toBe(true);
    expect(sparklineRects.filter((r) => r.getAttribute('fill-opacity') === '0.88')).toHaveLength(2);

    // Highlight Path in Tree binds arrow with non-breaking space
    const treeHighlightLink = [...container.querySelectorAll<HTMLAnchorElement>('a')].find((a) =>
      a.textContent?.includes('Highlight Path in Tree')
    );
    expect(treeHighlightLink?.textContent).toBe('Highlight Path in Tree\u00A0→');

    // Duplicate banner actions (Share, Family Tree, Migration Map) are absent from .kinship-banner
    const banner = container.querySelector('section[class*="kinship-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.querySelector('[class*="kinship-banner-links"]')).toBeNull();
    expect(banner?.querySelector('[data-testid="share-page-btn"]')).toBeNull();
    expect(banner?.querySelector('a[href="/tree"]')).toBeNull();
    expect(banner?.querySelector('a[href="/map"]')).toBeNull();

    // Filter toggle renders for > 12 people and starts collapsed
    const filterToggleBtn = banner?.querySelector<HTMLButtonElement>('button[aria-expanded]');
    expect(filterToggleBtn).not.toBeNull();
    expect(filterToggleBtn?.textContent?.trim()).toBe('Filter');
    expect(filterToggleBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(filterToggleBtn?.getAttribute('aria-controls')).toBe('kinship-relative-filter');
    expect(container.querySelector('input[aria-label="Filter relatives by name or year"]')).toBeNull();

    // Clicking Filter opens and focuses the search input with spellCheck={false}
    act(() => {
      filterToggleBtn?.click();
    });
    expect(filterToggleBtn?.getAttribute('aria-expanded')).toBe('true');
    const searchInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Filter relatives by name or year"]'
    );
    expect(searchInput).not.toBeNull();
    expect(searchInput?.getAttribute('spellcheck')).toBe('false');
    expect(document.activeElement).toBe(searchInput);

    // Consistent sentence-case DOM stat labels (styled uppercase via CSS) for screen readers
    expect(container.textContent).toContain('Kinship distance');
    expect(container.textContent).toContain('Overlapping years alive');
    expect(container.textContent).toContain('Shared places');

    // Non-breaking space between overlap duration count and 'yrs'
    expect(container.textContent).toContain('42\u00A0yrs');

    // Filter by '  Outsider  ' trims on blur and keeps both currently selected personA (Thomas) and personB (Abraham) in options
    if (searchInput) {
      act(() => {
        searchInput.focus();
      });
      setInputValue(searchInput, '  Outsider  ');
      act(() => {
        searchInput.blur();
      });
    }
    expect(searchInput?.value).toBe('Outsider');

    // Clicking Filter while a query is active keeps the search row open and focuses the input
    act(() => {
      filterToggleBtn?.click();
    });
    expect(filterToggleBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('input[aria-label="Filter relatives by name or year"]')).not.toBeNull();
    expect(document.activeElement).toBe(searchInput);

    const selects = container.querySelectorAll<HTMLSelectElement>('select');
    expect(selects[0]?.value).toBe('per_thomas');
    expect(selects[1]?.value).toBe('per_abraham');

    // Filter by alt_name ("Honest Abe"), birth year ("1830"), death year ("1901"), and clear button
    if (searchInput) {
      setInputValue(searchInput, 'Honest Abe');
    }
    if (searchInput) {
      setInputValue(searchInput, '1830');
    }
    if (searchInput) {
      setInputValue(searchInput, '1901');
    }
    expect([...(selects[1]?.options ?? [])].some((o) => o.value === 'per_unconnected')).toBe(true);

    const clearFilterBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear relative filter"]'
    );
    expect(clearFilterBtn).not.toBeNull();
    act(() => {
      clearFilterBtn?.click();
    });
    expect(searchInput?.value).toBe('');

    // Clicking Filter once cleared collapses the search row again
    act(() => {
      filterToggleBtn?.click();
    });
    expect(filterToggleBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('input[aria-label="Filter relatives by name or year"]')).toBeNull();

    // Select Person A directly via dropdown (Sarah Lincoln) & Person B (Robert Todd Lincoln) -> V-topology MRCA & non-overlapping sparkline
    if (selects[0]) {
      setSelectValue(selects[0], 'per_sarah');
    }
    if (selects[1]) {
      setSelectValue(selects[1], 'per_robert');
    }
    expect(container.querySelector('[data-testid="kinship-location"]')?.textContent).toBe(
      '/kinship?from=sarah-lincoln&to=robert-lincoln'
    );
    expect(container.textContent).toContain('Most Recent Common Ancestor');
    expect(container.querySelector('svg[aria-label*="with no overlap"]')).not.toBeNull();

    // Click Example chip -> updates URL to ?from=abraham-lincoln&to=mary-todd
    const presetBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Abraham ↔ Mary')
    );
    act(() => {
      presetBtn?.click();
    });
    expect(container.querySelector('[data-testid="kinship-location"]')?.textContent).toBe(
      '/kinship?from=abraham-lincoln&to=mary-todd'
    );
    expect(container.textContent).toContain('Springfield, Illinois');

    // Top Shared places stat links smoothly to #kinship-shared-places, moves focus there, and shared place chips bind arrow with nbsp
    const sharedPlacesAnchor = container.querySelector<HTMLAnchorElement>('a[href="#kinship-shared-places"]');
    expect(sharedPlacesAnchor).not.toBeNull();
    expect(sharedPlacesAnchor?.textContent).toContain('1 shared place');
    expect(sharedPlacesAnchor?.textContent).toContain('↓');
    const sharedPlacesSection = container.querySelector<HTMLElement>('#kinship-shared-places');
    expect(sharedPlacesSection).not.toBeNull();
    expect(sharedPlacesSection?.tabIndex).toBe(-1);
    const scrollIntoViewMock = vi.fn();
    if (sharedPlacesSection) {
      Object.defineProperty(sharedPlacesSection, 'scrollIntoView', {
        configurable: true,
        value: scrollIntoViewMock,
      });
    }
    act(() => {
      sharedPlacesAnchor?.click();
    });
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(document.activeElement).toBe(sharedPlacesSection);
    const sharedPlaceChip = container.querySelector<HTMLAnchorElement>('a[href="/place/springfield"]');
    expect(sharedPlaceChip?.textContent).toBe('Springfield, Illinois\u00A0→');

    // Swap -> updates URL to ?from=mary-todd&to=abraham-lincoln
    const swapBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Swap relatives"]');
    act(() => {
      swapBtn?.click();
    });
    expect(container.querySelector('[data-testid="kinship-location"]')?.textContent).toBe(
      '/kinship?from=mary-todd&to=abraham-lincoln'
    );

    // Browser Back restores previous URL pair (?from=abraham-lincoln&to=mary-todd)
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="nav-back"]')?.click();
    });
    expect(container.querySelector('[data-testid="kinship-location"]')?.textContent).toBe(
      '/kinship?from=abraham-lincoln&to=mary-todd'
    );
    expect(selects[0]?.value).toBe('per_abraham');
    expect(selects[1]?.value).toBe('per_mary');

    // Same-person edge state
    if (selects[1]) {
      setSelectValue(selects[1], 'per_abraham');
    }
    expect(container.querySelector('[data-testid="kinship-location"]')?.textContent).toBe(
      '/kinship?from=abraham-lincoln&to=abraham-lincoln'
    );
    expect(container.textContent).toContain('Same person selected: Abraham Lincoln');

    // Unconnected edge state
    if (selects[1]) {
      setSelectValue(selects[1], 'per_unconnected');
    }
    expect(container.querySelector('[data-testid="kinship-location"]')?.textContent).toBe(
      '/kinship?from=abraham-lincoln&to=john-outsider'
    );
    expect(container.textContent).toContain('No documented kinship path between');
  });

  it('omits both Filter toggle and search row when selectableCount is 12 or fewer', () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Small Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_SMALL' },
    });
    const smallPeople: Person[] = [
      makePerson({
        id: 'per_a',
        slug: 'clara-alder',
        full_name: 'Clara Alder',
        birth_year: 1840,
        death_year: 1905,
      }),
      makePerson({
        id: 'per_b',
        slug: 'henry-alder',
        full_name: 'Henry Alder',
        birth_year: 1865,
        death_year: 1930,
      }),
    ];
    const smallBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: { people: 2, living_redacted: 0, events: 0, residence_spans: 0, places: 0, sources: 0 },
      },
      people: smallPeople,
      places: [],
      events: [],
      residence_spans: [],
      place_ancestors: {},
      sources: [],
      kinship: [
        { from: 'per_a', to: 'per_b', relation: 'parent' },
        { from: 'per_b', to: 'per_a', relation: 'child' },
      ],
      narratives: [],
      media: [],
    };
    const container = mountElement(
      <MemoryRouter initialEntries={['/kinship']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={smallBundle}>
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const banner = container.querySelector('section[class*="kinship-banner"]');
    expect(banner?.querySelector('button[aria-expanded]')).toBeNull();
    expect(container.querySelector('input[aria-label="Filter relatives by name or year"]')).toBeNull();
  });

  it('renders empty archive notice gracefully when fewer than two people exist', () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Empty Archive', familyName: 'Empty', gedcomSourceName: 'EMPTY' },
    });
    const emptyBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: { people: 0, living_redacted: 0, events: 0, residence_spans: 0, places: 0, sources: 0 },
      },
      people: [],
      places: [],
      events: [],
      residence_spans: [],
      place_ancestors: {},
      sources: [],
      kinship: [],
      narratives: [],
      media: [],
    };
    const container = mountElement(
      <MemoryRouter initialEntries={['/kinship?from=unknown']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={emptyBundle}>
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(container.textContent).toContain('At least two people are needed to compare kinship.');
  });

  function buildFilterableKinshipFixture(): {
    readonly siteConfig: KinloomSiteConfig;
    readonly bundle: ArchiveBundle;
  } {
    const corePeople: Person[] = [
      makePerson({
        id: 'per_thomas',
        slug: 'thomas-lincoln',
        full_name: 'Thomas Lincoln',
        birth_year: 1778,
        death_year: 1851,
      }),
      makePerson({
        id: 'per_abraham',
        slug: 'abraham-lincoln',
        full_name: 'Abraham Lincoln',
        alt_names: ['Honest Abe'],
        birth_year: 1809,
        death_year: 1865,
      }),
      makePerson({
        id: 'per_sarah',
        slug: 'sarah-lincoln',
        full_name: 'Sarah Lincoln',
        birth_year: 1807,
        death_year: 1828,
      }),
      makePerson({
        id: 'per_robert',
        slug: 'robert-lincoln',
        full_name: 'Robert Todd Lincoln',
        birth_year: 1843,
        death_year: 1926,
      }),
      makePerson({
        id: 'per_unconnected',
        slug: 'john-outsider',
        full_name: 'John Outsider',
        birth_year: 1830,
        death_year: 1901,
      }),
    ];

    const extraPeople: Person[] = Array.from({ length: 10 }, (_, idx) =>
      makePerson({
        id: `per_extra_${idx}`,
        slug: `cousin-${idx + 1}`,
        full_name: `Cousin ${idx + 1} Hanks`,
        birth_year: 1790 + idx,
        death_year: 1860 + idx,
      })
    );

    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Lincoln Archive',
        familyName: 'Lincoln',
        gedcomSourceName: 'LINCOLN',
      },
      featuredKinshipPairs: [
        {
          label: 'Thomas <-> Abraham',
          fromId: 'thomas-lincoln',
          toId: 'abraham-lincoln',
        },
        {
          label: 'Sarah <-> Robert',
          fromId: 'sarah-lincoln',
          toId: 'robert-lincoln',
        },
      ],
    });

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: corePeople.length + extraPeople.length,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
        },
      },
      people: [...corePeople, ...extraPeople],
      places: [],
      events: [],
      residence_spans: [],
      place_ancestors: {},
      sources: [],
      kinship: [
        { from: 'per_thomas', to: 'per_abraham', relation: 'parent' },
        { from: 'per_abraham', to: 'per_thomas', relation: 'child' },
        { from: 'per_thomas', to: 'per_sarah', relation: 'parent' },
        { from: 'per_sarah', to: 'per_thomas', relation: 'child' },
        { from: 'per_abraham', to: 'per_robert', relation: 'parent' },
        { from: 'per_robert', to: 'per_abraham', relation: 'child' },
      ],
      narratives: [],
      media: [],
    };

    return { siteConfig, bundle };
  }

  it('does not rerun findKinshipPath when personFilter changes', () => {
    const { siteConfig, bundle } = buildFilterableKinshipFixture();
    const findKinshipPathSpy = vi.spyOn(kinloomCore, 'findKinshipPath');

    const container = mountElement(
      <MemoryRouter initialEntries={['/kinship']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const initialCalls = findKinshipPathSpy.mock.calls.length;
    expect(initialCalls).toBe(1);

    const banner = container.querySelector('section[class*="kinship-banner"]');
    const filterToggleBtn = banner?.querySelector<HTMLButtonElement>('button[aria-expanded]');
    act(() => {
      filterToggleBtn?.click();
    });

    const searchInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Filter relatives by name or year"]'
    );
    expect(searchInput).not.toBeNull();

    if (searchInput) {
      setInputValue(searchInput, 'O');
      setInputValue(searchInput, 'Ou');
      setInputValue(searchInput, 'Out');
      setInputValue(searchInput, 'Outsider');
      setInputValue(searchInput, 'Honest Abe');
      setInputValue(searchInput, '');
    }

    expect(findKinshipPathSpy).toHaveBeenCalledTimes(initialCalls);

    // Changing the selected person still invokes findKinshipPath
    const selects = container.querySelectorAll<HTMLSelectElement>('select');
    if (selects[1]) {
      setSelectValue(selects[1], 'per_robert');
    }
    expect(findKinshipPathSpy).toHaveBeenCalledTimes(initialCalls + 1);
  });

  it('keeps selectablePeople, result, presentation, topology, and sparkline references identical across filter keystrokes while updating fromOptions and toOptions', () => {
    const { siteConfig, bundle } = buildFilterableKinshipFixture();

    const capturedSelectablePeople: Array<readonly Person[]> = [];
    const origComputeSelectable = kinshipPageHelpers.computeSelectableKinshipPeople;
    vi.spyOn(kinshipPageHelpers, 'computeSelectableKinshipPeople').mockImplementation((people) => {
      const sorted = origComputeSelectable(people);
      capturedSelectablePeople.push(sorted);
      return sorted;
    });

    const capturedResultProps: kinshipResultSectionModule.KinshipResultSectionProps[] = [];
    const OrigResultSection = kinshipResultSectionModule.KinshipResultSection;
    vi.spyOn(kinshipResultSectionModule, 'KinshipResultSection').mockImplementation((props) => {
      capturedResultProps.push(props);
      return OrigResultSection(props);
    });

    const capturedSelectorProps: kinshipSelectorCardModule.KinshipSelectorCardProps[] = [];
    const OrigSelectorCard = kinshipSelectorCardModule.KinshipSelectorCard;
    vi.spyOn(kinshipSelectorCardModule, 'KinshipSelectorCard').mockImplementation((props) => {
      capturedSelectorProps.push(props);
      return OrigSelectorCard(props);
    });

    const container = mountElement(
      <MemoryRouter initialEntries={['/kinship']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(capturedSelectablePeople).toHaveLength(1);
    expect(capturedResultProps.length).toBeGreaterThanOrEqual(1);
    const initialResultProps = capturedResultProps[0];
    const initialSelectorProps = capturedSelectorProps[0];
    expect(initialResultProps?.result).not.toBeNull();
    expect(initialResultProps?.presentation).not.toBeNull();
    expect(initialResultProps?.topology).not.toBeNull();
    expect(initialResultProps?.sparkline).not.toBeNull();

    const banner = container.querySelector('section[class*="kinship-banner"]');
    const filterToggleBtn = banner?.querySelector<HTMLButtonElement>('button[aria-expanded]');
    act(() => {
      filterToggleBtn?.click();
    });

    const searchInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Filter relatives by name or year"]'
    );
    expect(searchInput).not.toBeNull();

    if (searchInput) {
      setInputValue(searchInput, 'Outsider');
      setInputValue(searchInput, 'Hanks');
    }

    // Sorting helper did not rerun across filter keystrokes, preserving selectablePeople identity
    expect(capturedSelectablePeople).toHaveLength(1);

    // Path/presentation derived objects keep identical object references on every render
    const latestResultProps = capturedResultProps.at(-1);
    expect(latestResultProps?.result).toBe(initialResultProps?.result);
    expect(latestResultProps?.presentation).toBe(initialResultProps?.presentation);
    expect(latestResultProps?.topology).toBe(initialResultProps?.topology);
    expect(latestResultProps?.sparkline).toBe(initialResultProps?.sparkline);

    // Filter options update on keystrokes and keep selected personA/personB when excluded by filter
    const outsiderSelectorProps = capturedSelectorProps.find((p) => p.normalizedFilter === 'outsider');
    expect(outsiderSelectorProps).toBeDefined();
    expect(outsiderSelectorProps?.fromOptions).not.toBe(initialSelectorProps?.fromOptions);
    expect(outsiderSelectorProps?.toOptions).not.toBe(initialSelectorProps?.toOptions);
    expect(outsiderSelectorProps?.fromOptions.map((p) => p.id)).toEqual(['per_thomas', 'per_unconnected']);
    expect(outsiderSelectorProps?.toOptions.map((p) => p.id)).toEqual(['per_abraham', 'per_unconnected']);

    const hanksSelectorProps = capturedSelectorProps.find((p) => p.normalizedFilter === 'hanks');
    expect(hanksSelectorProps).toBeDefined();
    expect(hanksSelectorProps?.fromOptions).not.toBe(outsiderSelectorProps?.fromOptions);
    expect(hanksSelectorProps?.toOptions).not.toBe(outsiderSelectorProps?.toOptions);
    expect(hanksSelectorProps?.fromOptions[0]?.id).toBe('per_thomas');
    expect(hanksSelectorProps?.toOptions[0]?.id).toBe('per_abraham');
    expect(hanksSelectorProps?.filteredCount).toBe(10);
  });

  it('computes staged kinship helpers directly and preserves empty-state defaults when loading or bundle is null', () => {
    const { siteConfig, bundle } = buildFilterableKinshipFixture();
    const peopleById = new Map(bundle.people.map((p) => [p.id, p]));
    const peopleBySlug = new Map(bundle.people.map((p) => [p.slug, p]));
    const placesById = new Map<string, Place>();

    const emptyPeopleById = new Map<string, Person>();
    const emptyPeopleBySlug = new Map<string, Person>();
    const emptySelectablePeople = kinshipPageHelpers.computeSelectableKinshipPeople(undefined);
    const emptyPairSelection = kinshipPageHelpers.computeKinshipPairSelection({
      featuredPairs: siteConfig.featuredKinshipPairs,
      fromParam: null,
      toParam: null,
      selectablePeople: emptySelectablePeople,
      peopleById: emptyPeopleById,
      peopleBySlug: emptyPeopleBySlug,
      loading: true,
      bundle: null,
    });
    const emptyPathPresentation = kinshipPageHelpers.computeKinshipPathPresentation({
      bundle: null,
      effectiveFromId: emptyPairSelection.effectiveFromId,
      effectiveToId: emptyPairSelection.effectiveToId,
      personA: emptyPairSelection.personA,
      personB: emptyPairSelection.personB,
      peopleById: emptyPeopleById,
      placesById,
    });
    const emptyFilterOptions = kinshipPageHelpers.computeKinshipFilterOptions({
      selectablePeople: emptySelectablePeople,
      personFilter: '',
      personA: emptyPairSelection.personA,
      personB: emptyPairSelection.personB,
    });

    expect(emptySelectablePeople).toEqual([]);
    expect(emptyPairSelection.visiblePresetsKey).toBe('');
    expect(emptyPathPresentation.result).toBeNull();
    expect(emptyPathPresentation.presentation).toBeNull();
    expect(emptyPathPresentation.topology).toBeNull();
    expect(emptyPathPresentation.sparkline).toBeNull();
    expect(emptyPathPresentation.treePathUrl).toBeNull();
    expect(emptyFilterOptions.filteredPeople).toEqual([]);
    expect(emptyFilterOptions.fromOptions).toEqual([]);
    expect(emptyFilterOptions.toOptions).toEqual([]);

    const fullSelectablePeople = kinshipPageHelpers.computeSelectableKinshipPeople(bundle.people);
    const fullPairSelection = kinshipPageHelpers.computeKinshipPairSelection({
      featuredPairs: siteConfig.featuredKinshipPairs,
      fromParam: 'thomas-lincoln',
      toParam: 'abraham-lincoln',
      selectablePeople: fullSelectablePeople,
      peopleById,
      peopleBySlug,
      loading: false,
      bundle,
    });
    const fullPathPresentation = kinshipPageHelpers.computeKinshipPathPresentation({
      bundle,
      effectiveFromId: fullPairSelection.effectiveFromId,
      effectiveToId: fullPairSelection.effectiveToId,
      personA: fullPairSelection.personA,
      personB: fullPairSelection.personB,
      peopleById,
      placesById,
    });
    const fullFilterOptions = kinshipPageHelpers.computeKinshipFilterOptions({
      selectablePeople: fullSelectablePeople,
      personFilter: 'Outsider',
      personA: fullPairSelection.personA,
      personB: fullPairSelection.personB,
    });

    expect(fullSelectablePeople).toHaveLength(bundle.people.length);
    expect(fullPairSelection.effectiveFromId).toBe('per_thomas');
    expect(fullPairSelection.effectiveToId).toBe('per_abraham');
    expect(fullFilterOptions.fromOptions.map((p) => p.id)).toEqual(['per_thomas', 'per_unconnected']);
    expect(fullFilterOptions.toOptions.map((p) => p.id)).toEqual(['per_abraham', 'per_unconnected']);
    expect(fullPathPresentation.result?.connected).toBe(true);
    expect(fullPathPresentation.presentation).not.toBeNull();
    expect(fullPathPresentation.topology).not.toBeNull();
    expect(fullPathPresentation.sparkline).not.toBeNull();
    expect(fullPathPresentation.treePathUrl).toContain('/tree?mode=full');
  });

  it('syncs the default featured pair into ?from=...&to=... using replace: true and renders an in-context Share Discovery button with relationship-aware title', async () => {
    const { siteConfig, bundle } = buildFilterableKinshipFixture();

    const container = mountElement(
      <MemoryRouter initialEntries={['/kinship']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <LocationHarness />
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    // Default featured pair is immediately synced into URL query parameters
    expect(container.querySelector('[data-testid="kinship-location"]')?.textContent).toBe(
      '/kinship?from=thomas-lincoln&to=abraham-lincoln'
    );

    // Share Discovery button is rendered inside KinshipResultSection with WCAG Label-in-Name parity
    const shareBtn = container.querySelector<HTMLButtonElement>('[data-testid="share-page-btn"]');
    expect(shareBtn).not.toBeNull();
    expect(shareBtn?.textContent).toContain('Share Discovery');
    expect(shareBtn?.getAttribute('aria-label')).toBe(
      'Share Discovery: Thomas Lincoln & Abraham Lincoln (Parent)'
    );

    // Clicking Share Discovery opens ShareInviteModal with the synced ?from=...&to=... link
    act(() => {
      shareBtn?.click();
    });
    await vi.waitFor(() => {
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    });
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('h2')?.textContent).toBe('Share kinship connection');
    expect(dialog?.textContent).toContain('view this relationship path');
    expect(dialog?.querySelector('[data-testid="share-modal-subject"]')?.textContent).toBe(
      'Thomas Lincoln & Abraham Lincoln (Parent)'
    );
  });

  it('renders error retry state on archive load failure, marks synthesized est./Living sparkline end years, omits out-of-range /time links, and adapts Share and empty-state copy', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER' },
    });

    // 1. Archive load failure renders error state instead of perpetual loading skeleton
    let shouldFail = true;
    const failingSource = {
      loadReadings: vi.fn(async () => null),
      loadArchive: vi.fn(async () => {
        if (shouldFail) {
          throw new Error('Archive fetch timed out');
        }
        return {
          etag: null,
          notModified: false,
          bundle: {
            meta: {
              build_mode: 'public' as const,
              generated_at: '2026-01-01T00:00:00Z',
              counts: { people: 1, living_redacted: 0, events: 0, residence_spans: 0, places: 0, sources: 0 },
            },
            people: [
              makePerson({ id: 'p_only', slug: 'only-alder', full_name: 'Only Alder', birth_year: 1850 }),
            ],
            places: [],
            events: [],
            residence_spans: [],
            place_ancestors: {},
            sources: [],
            kinship: [],
            narratives: [],
            media: [],
          },
        };
      }),
    } as unknown as kinloomCore.ArchiveDataSource;
    const errorContainer = mountElement(
      <MemoryRouter initialEntries={['/kinship']}>
        <ArchiveProvider siteConfig={siteConfig} dataSource={failingSource}>
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await vi.waitFor(() => {
      expect(errorContainer.textContent).toContain('Unable to load kinship archive');
    });
    shouldFail = false;
    const retryBtn = [...errorContainer.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Try again'
    );
    expect(retryBtn).toBeDefined();
    act(() => {
      retryBtn?.click();
    });
    await vi.waitFor(() => {
      expect(errorContainer.textContent).toContain('This archive needs at least two visible people');
    });

    // 2. Synthesized death year ("est."), Living end year, out-of-range /time (>1995), and unconnected "Share"
    const pEst = makePerson({
      id: 'p_est',
      slug: 'est-alder',
      full_name: 'Est Alder',
      birth_year: 1996,
      death_year: null,
      is_living: false,
    });
    const pLiving = makePerson({
      id: 'p_liv',
      slug: 'liv-alder',
      full_name: 'Liv Alder',
      birth_year: 2000,
      death_year: null,
      is_living: true,
    });
    const modernBundle: ArchiveBundle = {
      meta: {
        build_mode: 'private',
        generated_at: '2026-01-01T00:00:00Z',
        counts: { people: 2, living_redacted: 0, events: 0, residence_spans: 0, places: 0, sources: 0 },
      },
      people: [pEst, pLiving],
      places: [],
      events: [],
      residence_spans: [],
      place_ancestors: {},
      sources: [],
      kinship: [],
      narratives: [],
      media: [],
    };
    const modernContainer = mountElement(
      <MemoryRouter initialEntries={['/kinship?from=est-alder&to=liv-alder']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={modernBundle}>
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(modernContainer.textContent).toContain('est. 2068');
    expect(modernContainer.textContent).toContain('2000–Living');
    expect(modernContainer.querySelector('a[href^="/time?year="]')).toBeNull();
    const shareBtn = modernContainer.querySelector<HTMLButtonElement>('[data-testid="share-page-btn"]');
    expect(shareBtn?.textContent?.trim()).toBe('Share');

    // 3. Unknown-dates person on path + mobile filter/selector toggles + shared-places anchor click
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((q: string) => ({
      matches: q.includes('max-width'),
      media: q,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const manyPeople: Person[] = [
      makePerson({
        id: 'per_a',
        slug: 'abraham-lincoln',
        full_name: 'Abraham Lincoln',
        birth_year: 1809,
        death_year: 1865,
      }),
      makePerson({
        id: 'per_b',
        slug: 'robert-lincoln',
        full_name: 'Robert Todd Lincoln',
        birth_year: null,
        death_year: null,
      }),
      ...Array.from({ length: 12 }, (_, idx) =>
        makePerson({
          id: `per_m_${idx}`,
          slug: `member-${idx}`,
          full_name: `Member ${idx} Lincoln`,
          birth_year: 1800 + idx,
          death_year: 1870 + idx,
        })
      ),
    ];
    const sharedPlace: Place = {
      id: 'pl_spg2',
      slug: 'springfield',
      name: 'Springfield',
      full_name: 'Springfield, Illinois',
      place_type: 'town',
      parent_id: null,
      lat: 39.8,
      lng: -89.65,
      historical_names: [],
      summary: '',
    };
    const withUnknownDates: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: manyPeople.length,
          living_redacted: 0,
          events: 1,
          residence_spans: 0,
          places: 1,
          sources: 0,
        },
      },
      people: manyPeople,
      places: [sharedPlace],
      events: [
        {
          id: 'ev_spg',
          title: 'Springfield residence',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'residence',
          edtf_date: '1850',
          display_date: '1850',
          year: 1850,
          time_min: 1850,
          time_max: 1850,
          place_id: 'pl_spg2',
          summary: '',
          participants: [
            { person_id: 'per_a', role: 'principal' },
            { person_id: 'per_b', role: 'principal' },
          ],
          sources: [],
        },
      ],
      residence_spans: [],
      place_ancestors: { pl_spg2: [] },
      sources: [],
      kinship: [
        { from: 'per_a', to: 'per_b', relation: 'parent' },
        { from: 'per_b', to: 'per_a', relation: 'child' },
      ],
      narratives: [],
      media: [],
    };
    const mobileContainer = mountElement(
      <MemoryRouter initialEntries={['/kinship?from=abraham-lincoln&to=robert-lincoln']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={withUnknownDates}>
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(mobileContainer.textContent).toContain('Dates unknown');
    const sharedPlacesLink = mobileContainer.querySelector<HTMLAnchorElement>(
      'a[href="#kinship-shared-places"]'
    );
    if (sharedPlacesLink) {
      act(() => {
        sharedPlacesLink.click();
      });
    }
    const changePeopleBtn = [...mobileContainer.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.includes('Change people') || b.textContent?.includes('Done')
    );
    if (changePeopleBtn) {
      act(() => {
        changePeopleBtn.click();
      });
    }
    const filterToggle = mobileContainer.querySelector<HTMLButtonElement>(
      'button[aria-label*="Filter"], button[aria-controls*="filter"]'
    );
    if (filterToggle) {
      act(() => {
        filterToggle.click();
      });
    }
    const filterInput = mobileContainer.querySelector<HTMLInputElement>('input[type="search"]');
    if (filterInput) {
      setInputValue(filterInput, 'Abraham');
    }
    if (filterToggle) {
      act(() => {
        filterToggle.click();
      });
    }
    if (changePeopleBtn) {
      act(() => {
        changePeopleBtn.click();
      });
    }
    window.matchMedia = origMatchMedia;
  });
});

describe('KinshipPage multi-path pedigree-collapse disclosure (P1.1)', () => {
  it('renders expandable multi-path disclosure with disambiguated summaries and per-path Tree links, and hides disclosure on single-path pairs', () => {
    const ancestor = makePerson({
      id: 'per_anc',
      slug: 'thomas-jones-sr',
      full_name: 'Thomas Jones',
      given_name: 'Thomas',
      surname: 'Jones',
      birth_year: 1780,
      death_year: 1850,
    });
    const branchA = makePerson({
      id: 'per_mid_a',
      slug: 'thomas-jones-jr',
      full_name: 'Thomas Jones',
      given_name: 'Thomas',
      surname: 'Jones',
      birth_year: 1808,
      death_year: 1879,
    });
    const branchB = makePerson({
      id: 'per_mid_b',
      slug: 'clara-jones',
      full_name: 'Clara Jones',
      given_name: 'Clara',
      surname: 'Jones',
      birth_year: 1812,
      death_year: 1885,
    });
    const descendant = makePerson({
      id: 'per_desc',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      birth_year: 1842,
      death_year: 1916,
    });
    const singleBranchLeaf = makePerson({
      id: 'per_leaf',
      slug: 'elena-jones',
      full_name: 'Elena Jones',
      given_name: 'Elena',
      surname: 'Jones',
      birth_year: 1870,
      death_year: 1940,
    });

    const siteConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Jones Pedigree Collapse Archive',
        familyName: 'Jones',
        gedcomSourceName: 'JONES',
      },
    });

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: 5,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
        },
      },
      people: [ancestor, branchA, branchB, descendant, singleBranchLeaf],
      places: [],
      events: [],
      residence_spans: [],
      place_ancestors: {},
      sources: [],
      kinship: [
        // Pedigree collapse diamond: ancestor -> branchA -> descendant AND ancestor -> branchB -> descendant
        { from: 'per_anc', to: 'per_mid_a', relation: 'parent' },
        { from: 'per_anc', to: 'per_mid_b', relation: 'parent' },
        { from: 'per_mid_a', to: 'per_desc', relation: 'parent' },
        { from: 'per_mid_b', to: 'per_desc', relation: 'parent' },
        // Single-path leaf off descendant
        { from: 'per_desc', to: 'per_leaf', relation: 'parent' },
      ],
      narratives: [],
      media: [],
    };

    // Also verifies ?a= & ?b= query param fallback aliases
    const multiContainer = mountElement(
      <MemoryRouter initialEntries={['/kinship?a=thomas-jones-sr&b=sidney-jones']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const disclosure = multiContainer.querySelector<HTMLDetailsElement>('details');
    expect(disclosure).not.toBeNull();
    expect(disclosure?.querySelector('summary')?.textContent).toContain('2 family paths');

    const pathItems = Array.from(disclosure?.querySelectorAll('ol > li') ?? []);
    expect(pathItems).toHaveLength(2);
    expect(pathItems[0]?.textContent).toContain('Path 1 · Shortest');
    expect(pathItems[0]?.textContent).toContain('Grandparent of');
    expect(pathItems[0]?.textContent).toContain('2 steps');
    expect(pathItems[1]?.textContent).toContain('Path 2');

    // Progressive disambiguation distinguishes the two "Thomas Jones" records by birth year
    const combinedListText = disclosure?.textContent ?? '';
    expect(combinedListText).toContain('Thomas Jones (1780)');
    expect(combinedListText).toContain('Thomas Jones (1808)');
    expect(combinedListText).toContain('Clara');

    const treeLinks = Array.from(disclosure?.querySelectorAll<HTMLAnchorElement>('a') ?? []);
    expect(treeLinks).toHaveLength(2);
    expect(treeLinks[0]?.getAttribute('href')).toBe(
      '/tree?mode=full&focus=thomas-jones-sr&path=thomas-jones-sr%2Cthomas-jones-jr%2Csidney-jones'
    );
    expect(treeLinks[1]?.getAttribute('href')).toBe(
      '/tree?mode=full&focus=thomas-jones-sr&path=thomas-jones-sr%2Cclara-jones%2Csidney-jones'
    );

    // Single-path pair (descendant -> singleBranchLeaf) renders NO multi-path disclosure
    const singleContainer = mountElement(
      <MemoryRouter initialEntries={['/kinship?from=sidney-jones&to=elena-jones']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(singleContainer.querySelector('details')).toBeNull();

    // Direct 1-step + longer 2-step marriage triangle exercises singular "1 step" badge
    const triangleBundle: ArchiveBundle = {
      ...bundle,
      kinship: [
        { from: 'per_anc', to: 'per_mid_a', relation: 'parent' },
        { from: 'per_anc', to: 'per_mid_b', relation: 'parent' },
        { from: 'per_mid_a', to: 'per_mid_b', relation: 'spouse' },
      ],
    };
    const triangleContainer = mountElement(
      <MemoryRouter initialEntries={['/kinship?from=thomas-jones-jr&to=clara-jones']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={triangleBundle}>
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const triDisclosure = triangleContainer.querySelector<HTMLDetailsElement>('details');
    expect(triDisclosure?.textContent).toContain('2 family paths');
    expect(triDisclosure?.textContent).toContain('1 step');
    expect(triDisclosure?.textContent).toContain('2 steps');

    // Mobile filter toggle + clear flow when > 12 selectable people
    const origInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const largeMobileBundle: ArchiveBundle = {
      ...bundle,
      people: [
        ...bundle.people,
        ...Array.from({ length: 10 }, (_, idx) =>
          makePerson({ id: `per_m_${idx}`, full_name: `Mobile Relative ${idx}` })
        ),
      ],
    };
    const mobileFilterContainer = mountElement(
      <MemoryRouter initialEntries={['/kinship?from=thomas-jones-sr&to=sidney-jones']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={largeMobileBundle}>
          <KinshipPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const mobileFilterBtn = mobileFilterContainer.querySelector<HTMLButtonElement>(
      'button[aria-controls="kinship-relative-filter"]'
    );
    expect(mobileFilterBtn).not.toBeNull();
    act(() => {
      mobileFilterBtn?.click();
    });
    const mobileSearchInput = mobileFilterContainer.querySelector<HTMLInputElement>(
      '#kinship-relative-filter input[type="search"]'
    );
    if (mobileSearchInput) {
      setInputValue(mobileSearchInput, 'Thomas');
    }
    act(() => {
      mobileFilterBtn?.click();
    });
    const doneToggle = Array.from(mobileFilterContainer.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Done')
    );
    act(() => {
      doneToggle?.click();
    });
    const changeToggle = Array.from(mobileFilterContainer.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Change people')
    );
    act(() => {
      changeToggle?.click();
    });
    act(() => {
      mobileFilterBtn?.click();
    });
    act(() => {
      mobileFilterBtn?.click();
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });
  });

  it('handles buildKinshipAlternativePathItems and buildKinshipTreePathUrlForIds edge cases', () => {
    const peopleById = new Map<string, Person>([
      ['p1', makePerson({ id: 'p1', slug: 'p1-slug', full_name: 'Alice One' })],
      ['p2', makePerson({ id: 'p2', slug: 'p2-slug', full_name: 'Bob Two' })],
    ]);
    expect(kinshipPageHelpers.buildKinshipTreePathUrlForIds(['p1'], peopleById.get('p1'), peopleById)).toBe(
      null
    );
    expect(
      kinshipPageHelpers.buildKinshipTreePathUrlForIds(['p1', 'p_missing'], peopleById.get('p1'), peopleById)
    ).toBe('/tree?mode=full&focus=p1-slug&path=p1-slug%2Cp_missing');
    expect(
      kinshipPageHelpers.buildKinshipAlternativePathItems(null, peopleById.get('p1'), peopleById)
    ).toEqual([]);
    expect(
      kinshipPageHelpers.buildKinshipAlternativePathItems(
        {
          connected: true,
          fromId: 'p1',
          toId: 'p2',
          truncated: false,
          paths: [
            {
              steps: [{ fromId: 'p1', toId: 'p2', relation: 'parent' }],
              personIds: ['p1', 'p2'],
              relationshipLabel: 'Parent of',
              summary: 'Alice → Bob',
            },
          ],
        },
        peopleById.get('p1'),
        peopleById
      )
    ).toEqual([]);
  });
});
