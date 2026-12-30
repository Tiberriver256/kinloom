import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchiveBundle, KinloomSiteConfig, Person, Place } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import * as peopleDirectoryModel from '../lib/peopleDirectoryModel.js';
import { IndexPage } from './IndexPage.js';

(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

const mountedRoots: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
  while (mountedRoots.length > 0) {
    const entry = mountedRoots.pop();
    if (!entry) {
      break;
    }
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
    event_count: 2,
    media_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

function makeBundle(
  people: Person[],
  places: Place[] = [],
  kinship: ArchiveBundle['kinship'] = []
): ArchiveBundle {
  return {
    meta: {
      build_mode: 'private',
      generated_at: '2026-01-01T00:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: places.length,
        sources: 0,
      },
    },
    people,
    places,
    events: [],
    residence_spans: [],
    place_ancestors: {},
    sources: [],
    kinship,
    narratives: [],
    media: [],
  };
}

const LocationEcho: React.FC = () => {
  const loc = useLocation();
  const navigate = useNavigate();
  return (
    <div>
      <output data-testid="location-echo">{`${loc.pathname}${loc.search}`}</output>
      <button
        type="button"
        data-testid="push-query-url"
        onClick={() => {
          void navigate('/?q=Gideon');
        }}
      >
        Navigate Query
      </button>
    </div>
  );
};

describe('IndexPage People Directory (#65)', () => {
  it('renders By Era monotonic sections with era-header /time?year= links, subtitles, A–Z switch, URL sync, and demoted GEDCOM export', () => {
    const place: Place = {
      id: 'plc_hud',
      slug: 'hudsonville',
      name: 'Hudsonville',
      full_name: 'Hudsonville, Michigan',
      place_type: 'town',
      parent_id: null,
      lat: 42.87,
      lng: -85.86,
      historical_names: [],
      summary: '',
    };

    const people: Person[] = [
      makePerson({
        id: 'p_1640',
        full_name: 'Gideon Alder',
        birth_year: 1640,
        death_year: 1705,
        branch: 'alder',
        primary_place_id: 'plc_hud',
      }),
      makePerson({
        id: 'p_1821',
        full_name: 'Clara Birch',
        birth_year: 1821,
        death_year: 1898,
        branch: 'birch',
        portrait_url: 'media/clara.jpg',
        media_count: 1,
      }),
      makePerson({
        id: 'p_1855',
        full_name: 'Henry Alder',
        birth_year: 1855,
        death_year: 1928,
        branch: 'alder',
        media_count: 2,
        primary_place_id: 'plc_hud',
      }),
      makePerson({
        id: 'p_living',
        full_name: 'Sam Rowan',
        birth_year: 1991,
        is_living: true,
        branch: 'birch',
        event_count: 0,
        primary_place_id: null,
      }),
    ];

    const siteConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Alder & Birch Archive',
        familyName: 'Alder & Birch',
        gedcomSourceName: 'ALDER_BIRCH',
        description: 'Three centuries of orchards and timber.',
      },
      branches: [
        { id: 'alder', label: 'Alder Line', description: 'Michigan orchard homesteaders.' },
        { id: 'birch', label: 'Birch Line', description: 'Coastal Maine shipwrights.' },
      ],
      defaultBranchId: 'alder',
    });

    const kinship: ArchiveBundle['kinship'] = [
      { from: 'p_1640', to: 'p_1821', relation: 'parent' },
      { from: 'p_1821', to: 'p_1855', relation: 'parent' },
    ];

    const container = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={makeBundle(people, [place], kinship)}>
          <IndexPage />
          <LocationEcho />
        </ArchiveProvider>
      </MemoryRouter>
    );

    // Calm browse toolbar: filter input, By Generation | A-Z switch, All Branches select, With photos (N)
    const filterBar = container.querySelector('.index-filter-bar');
    expect(filterBar).toBeTruthy();
    const filterInput = filterBar?.querySelector<HTMLInputElement>('input[type="search"]');
    expect(filterInput?.placeholder).toBe('Filter people by name or place…');
    expect(filterInput?.getAttribute('spellcheck')).toBe('false');
    expect(filterBar?.textContent).toContain('By Generation');
    expect(filterBar?.textContent).toContain('A-Z');
    expect(filterBar?.textContent).toContain('With photos (2)');
    // Demoted Export GEDCOM must NOT be in the browse filter bar
    expect(filterBar?.textContent).not.toContain('Export GEDCOM');

    // Demoted utility footer bar owns Export GEDCOM (N)
    const utilityBar = container.querySelector('.index-archive-utility-bar');
    expect(utilityBar?.textContent).toContain('Showing 4 of 4 people');
    expect(utilityBar?.textContent).toContain('Export GEDCOM (4)');

    // Accordion toolbar and newest-first collapsed <details> groups (Living first, Generation I last)
    expect(container.querySelector('#directory-groups-heading')?.textContent).toBe('Browse by generation');
    const toggleAllBtn = container.querySelector<HTMLButtonElement>('.index-directory-toggle-all');
    expect(toggleAllBtn?.textContent).toBe('Expand all');
    expect(toggleAllBtn?.getAttribute('aria-expanded')).toBe('false');

    const groups = [...container.querySelectorAll<HTMLDetailsElement>('details[data-directory-group]')];
    expect(groups.map((g) => g.id)).toEqual([
      'dir-sec-living',
      'dir-sec-gen-3',
      'dir-sec-gen-2',
      'dir-sec-gen-1',
    ]);
    expect(groups.every((g) => !g.open)).toBe(true);
    expect(groups.map((g) => g.querySelector('.index-group-title')?.textContent)).toEqual([
      'Living relatives',
      'Generation III',
      'Generation II',
      'Generation I',
    ]);
    expect(groups.map((g) => g.querySelector('.index-group-count')?.textContent)).toEqual([
      '1\u00A0person',
      '1\u00A0person',
      '1\u00A0person',
      '1\u00A0person',
    ]);
    // Closed groups defer mounting person cards and snapshot links until opened
    expect(container.querySelectorAll('.index-group-body').length).toBe(0);
    expect(container.querySelectorAll('.person-card, .living-row-item').length).toBe(0);

    // No headings or interactive controls nested inside <summary>
    for (const g of groups) {
      const summary = g.querySelector('summary');
      expect(summary?.querySelector('h1,h2,h3,h4,h5,h6')).toBeNull();
      expect(summary?.querySelector('a,button,input,select,textarea')).toBeNull();
    }

    // Expand all mounts era snapshot links and living rows cleanly
    act(() => {
      toggleAllBtn?.click();
    });
    expect(container.querySelector('a[href="/time?year=1640"]')?.textContent).toBe('1640 snapshot →');
    expect(container.querySelector('a[href="/time?year=1821"]')?.textContent).toBe('1821 snapshot →');
    expect(container.querySelector('.index-section-meta-sep')).toBeNull();

    // Compact living section renders named living relative with b. YYYY · Living and suppresses boilerplate
    const livingSection = container.querySelector<HTMLDetailsElement>('#dir-sec-living');
    expect(livingSection?.textContent).toContain('Sam Rowan');
    expect(livingSection?.textContent).toContain('b. 1991 · Living');
    expect(livingSection?.textContent).not.toContain('Location unrecorded');
    expect(livingSection?.textContent).not.toContain('0 events');
    expect(livingSection?.textContent).not.toContain('milestone');

    // Branch selector updates URL (?branch=birch) and renders Family Tree scent link
    const branchSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Filter by family branch"]'
    );
    expect(branchSelect).toBeTruthy();
    if (branchSelect) {
      setSelectValue(branchSelect, 'birch');
    }
    expect(container.querySelector('[data-testid="location-echo"]')?.textContent).toBe('/?branch=birch');
    expect(container.textContent).toContain('Coastal Maine shipwrights.');
    expect(container.querySelector('a[href="/tree?branch=birch"]')?.textContent).toContain(
      'View branch in Family Tree'
    );
    expect(container.textContent).toContain('Clara Birch');
    expect(container.textContent).not.toContain('Henry Alder');

    // Switch to A–Z updates URL (?branch=birch&view=az) and includes living relative in surname bucket without boilerplate
    const azBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'A-Z'
    );
    act(() => {
      azBtn?.click();
    });
    expect(container.querySelector('[data-testid="location-echo"]')?.textContent).toBe(
      '/?branch=birch&view=az'
    );
    expect(container.querySelector('#directory-groups-heading')?.textContent).toBe('Browse alphabetically');
    expect(container.querySelector('#dir-sec-living')).toBeNull();
    const rSection = container.querySelector<HTMLDetailsElement>('#dir-sec-az-r');
    expect(rSection?.open).toBe(false);
    expect(rSection?.querySelector('.index-group-body')).toBeNull();

    // Expand all in A-Z view mounts cards for active branch
    act(() => {
      container.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.click();
    });
    expect(rSection?.open).toBe(true);
    expect(rSection?.textContent).toContain('Sam Rowan');
    expect(rSection?.textContent).toContain('b. 1991 · Living');
    expect(rSection?.textContent).not.toContain('Location unrecorded');
    expect(rSection?.textContent).not.toContain('0 events');
    expect(rSection?.textContent).not.toContain('milestone');

    // With photos toggle filters down to Clara Birch and persists ?photos=1 in URL
    const photosBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('With photos (1)')
    );
    act(() => {
      photosBtn?.click();
    });
    expect(container.querySelector('[data-testid="location-echo"]')?.textContent).toBe(
      '/?branch=birch&view=az&photos=1'
    );
    expect(container.textContent).toContain('Clara Birch');
    expect(container.textContent).not.toContain('Sam Rowan');

    // Clear resets query, branch, and photo filter
    const clearBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Clear'
    );
    act(() => {
      clearBtn?.click();
    });
    expect(container.querySelector('[data-testid="location-echo"]')?.textContent).toBe('/?view=az');
    act(() => {
      container.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.click();
    });
    expect(container.textContent).toContain('Henry Alder');

    // External URL query navigation syncs input value cleanly
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="push-query-url"]')?.click();
    });
    expect(filterInput?.value).toBe('Gideon');
    expect(container.textContent).toContain('Gideon Alder');
    expect(container.textContent).not.toContain('Clara Birch');
  });

  it('restores ?q= & ?photos=1 from initial URL, supports single-field search clear & blur trim, exports filtered GEDCOM, and renders curly-quoted filter-empty states', async () => {
    const place: Place = {
      id: 'plc_hud',
      slug: 'hudsonville',
      name: 'Hudsonville',
      full_name: 'Hudsonville, Michigan',
      place_type: 'town',
      parent_id: null,
      lat: 42.87,
      lng: -85.86,
      historical_names: [],
      summary: '',
    };
    const people: Person[] = [
      makePerson({
        id: 'p_clara',
        full_name: 'Clara Birch',
        birth_year: 1821,
        death_year: 1898,
        branch: 'birch',
        portrait_url: 'media/clara.jpg',
        media_count: 1,
      }),
      makePerson({
        id: 'p_living_rich',
        full_name: 'Sam Rowan',
        birth_year: 1991,
        is_living: true,
        branch: 'birch',
        event_count: 2,
        media_count: 1,
        primary_place_id: 'plc_hud',
      }),
    ];
    const config = parseKinloomConfig({
      site: { title: 'Birch Archive', familyName: 'Birch', gedcomSourceName: 'BIRCH' },
      branches: [
        { id: 'alder', label: 'Alder Line' },
        { id: 'birch', label: 'Birch Line' },
      ],
      defaultBranchId: 'birch',
    });

    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-gedcom');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const container = mountElement(
      <MemoryRouter initialEntries={['/?q=Rowan&photos=1&branch=birch']}>
        <ArchiveProvider siteConfig={config} initialBundle={makeBundle(people, [place])}>
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    // LivingRelativeRow shows place, milestones, and media badge when present, and auto-opens under active ?q=
    const livingSection = container.querySelector<HTMLDetailsElement>('#dir-sec-living');
    expect(livingSection?.open).toBe(true);
    expect(livingSection?.textContent).toContain('Sam Rowan');
    expect(livingSection?.textContent).toContain('Hudsonville, Michigan');

    // Export GEDCOM creates blob download and status message
    const exportBtn = container.querySelector<HTMLButtonElement>('.index-export-link');
    await act(async () => {
      exportBtn?.click();
      await vi.waitFor(() => {
        expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      });
    });
    expect(container.querySelector('.index-export-status')?.textContent).toContain('Exported 1 relative');

    // Empty filter state with both query + photos active, blur whitespace trim, single-field clear button, and Clear filters button
    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
    if (searchInput) {
      act(() => {
        searchInput.focus();
      });
      setInputValue(searchInput, '  Nobody  ');
      act(() => {
        searchInput.blur();
      });
    }
    expect(searchInput?.value).toBe('Nobody');
    expect(container.textContent).toContain('No relatives with photos matched \u201CNobody\u201D.');

    // Single-field search clear button clears only the query while preserving active With photos filter
    const clearQueryBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear search query"]'
    );
    expect(clearQueryBtn).not.toBeNull();
    act(() => {
      clearQueryBtn?.click();
    });
    expect(searchInput?.value).toBe('');
    expect(document.activeElement).toBe(searchInput);
    expect(container.querySelector('button[aria-label="Clear search query"]')).toBeNull();
    act(() => {
      container.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.click();
    });
    expect(container.textContent).toContain('Clara Birch');

    if (searchInput) {
      setInputValue(searchInput, 'Nobody');
    }
    const photosBtn = container.querySelector<HTMLButtonElement>('.index-media-filter-btn');
    act(() => {
      photosBtn?.click();
    });
    expect(container.textContent).toContain('No relatives matched \u201CNobody\u201D.');

    const clearEmptyBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Clear filters'
    );
    act(() => {
      clearEmptyBtn?.click();
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.click();
    });
    expect(container.textContent).toContain('Clara Birch');
  });

  it('hides All Branches selector for single-branch archives and restores ?view=az&branch= on initial load', () => {
    const singleBranchConfig = parseKinloomConfig({
      site: { title: 'Rowan Archive', familyName: 'Rowan', gedcomSourceName: 'ROWAN' },
      branches: [{ id: 'rowan', label: 'Rowan Line' }],
      defaultBranchId: 'rowan',
    });
    const people = [
      makePerson({ id: 'p1', full_name: 'Ada Rowan', birth_year: 1860, death_year: 1930, branch: 'rowan' }),
      makePerson({ id: 'p2', full_name: 'Owen Cedar', birth_year: 1865, death_year: 1940, branch: 'rowan' }),
    ];

    const container = mountElement(
      <MemoryRouter initialEntries={['/?view=az']}>
        <ArchiveProvider siteConfig={singleBranchConfig} initialBundle={makeBundle(people)}>
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(container.querySelector('select[aria-label="Filter by family branch"]')).toBeNull();
    const azBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'A-Z'
    );
    expect(azBtn?.getAttribute('aria-pressed')).toBe('true');
    const sectionLabels = [
      ...container.querySelectorAll('details[data-directory-group] .index-group-title'),
    ].map((s) => s.textContent);
    expect(sectionLabels).toEqual(['C', 'R']);
    const groups = [...container.querySelectorAll<HTMLDetailsElement>('details[data-directory-group]')];
    expect(groups.every((g) => !g.open)).toBe(true);
  });

  it('starts Living and Generation groups collapsed, renders Sticky Jump Strip (> 25) with Living first, opens targets on jump click, and enforces 18-card section growth guard (> 24)', async () => {
    const historical25: Person[] = Array.from({ length: 25 }, (_, idx) =>
      makePerson({
        id: `hist_${idx}`,
        full_name: `Ancestor ${String(idx + 1).padStart(2, '0')} Alder`,
        birth_year: 1850 + idx,
        death_year: 1920 + idx,
      })
    );
    const living14: Person[] = Array.from({ length: 14 }, (_, idx) =>
      makePerson({
        id: `liv_${idx}`,
        full_name: `Cousin ${String(idx + 1).padStart(2, '0')} Rowan`,
        birth_year: 1980 + idx,
        is_living: true,
        event_count: 0,
      })
    );

    const config = parseKinloomConfig({
      site: { title: 'Large Archive', familyName: 'Alder', gedcomSourceName: 'ALDER' },
    });

    const container = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={config} initialBundle={makeBundle([...historical25, ...living14])}>
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    // By Generation omits the redundant jump strip above collapsed generation groups
    expect(container.querySelector('nav[aria-label="Jump to generation"]')).toBeNull();

    const eraSection = container.querySelector<HTMLDetailsElement>('#dir-sec-gen-1');
    const livingSection = container.querySelector<HTMLDetailsElement>('#dir-sec-living');
    expect(livingSection?.open).toBe(false);
    expect(eraSection?.open).toBe(false);
    expect(eraSection?.querySelectorAll('.person-card').length).toBe(0);
    expect(livingSection?.querySelectorAll('li').length).toBe(0);

    await act(async () => {
      eraSection?.querySelector<HTMLElement>('summary')?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(eraSection?.open).toBe(true);
    expect(eraSection?.querySelectorAll('.person-card').length).toBe(18);

    const showAllBtn = [...(eraSection?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Show all 25'
    );
    expect(showAllBtn).toBeTruthy();
    act(() => {
      showAllBtn?.click();
    });
    expect(eraSection?.querySelectorAll('.person-card').length).toBe(25);

    await act(async () => {
      livingSection?.querySelector<HTMLElement>('summary')?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(livingSection?.open).toBe(true);
    expect(livingSection?.querySelectorAll('li').length).toBe(14);
    expect(container.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.textContent).toBe(
      'Collapse all'
    );

    await act(async () => {
      livingSection?.querySelector<HTMLElement>('summary')?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(livingSection?.open).toBe(false);
    expect(container.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.textContent).toBe(
      'Expand all'
    );

    const azBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'A-Z'
    );
    const eraBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'By Generation'
    );
    await act(async () => {
      azBtn?.click();
    });
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (container.querySelector('nav[aria-label="Jump to surname letter"]')) {
        break;
      }
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    const azJumpNav = container.querySelector('nav[aria-label="Jump to surname letter"]');
    expect(azJumpNav).toBeTruthy();
    const firstAzJump = azJumpNav?.querySelector<HTMLAnchorElement>('a');
    const firstAzTargetId = firstAzJump?.getAttribute('href')?.slice(1) ?? '';
    const firstAzDetails = container.querySelector<HTMLDetailsElement>(`#${firstAzTargetId}`);
    expect(firstAzDetails?.open).toBe(false);
    act(() => {
      firstAzJump?.click();
    });
    expect(firstAzDetails?.open).toBe(true);
    act(() => {
      eraBtn?.click();
    });
    act(() => {
      azBtn?.click();
    });
    expect(container.querySelector('nav[aria-label="Jump to surname letter"]')).toBeTruthy();
    act(() => {
      eraBtn?.click();
    });
    expect(container.querySelector('nav[aria-label="Jump to generation"]')).toBeNull();
    expect(container.querySelector('nav[aria-label="Jump to surname letter"]')).toBeNull();

    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
    if (searchInput) {
      setInputValue(searchInput, 'Cousin 03');
    }
    const livingAfterSearch = container.querySelector<HTMLDetailsElement>('#dir-sec-living');
    expect(livingAfterSearch?.open).toBe(true);
    expect(livingAfterSearch?.textContent).toContain('Cousin 03 Rowan');
    expect(livingAfterSearch?.textContent).toContain('b. 1982 · Living');

    if (searchInput) {
      setInputValue(searchInput, '');
    }
    expect(container.querySelector<HTMLDetailsElement>('#dir-sec-living')?.open).toBe(false);
    expect(container.querySelector<HTMLDetailsElement>('#dir-sec-gen-1')?.open).toBe(false);
  });

  it('renders optional Archive Frontispiece with kicker, editorial intro, high-priority ArchivalImage, caption, and featured links', () => {
    const config = parseKinloomConfig({
      site: { title: 'Cedar Archive', familyName: 'Cedar', gedcomSourceName: 'CEDAR' },
      extensions: {
        frontispiece: {
          kicker: 'Archival Folio',
          headline: 'The Cedar Valley Papers',
          intro: 'Letters, survey plats, and census ledgers from 1790 to 1960.',
          image: 'media/valley.jpg',
          imageAlt: 'Cedar Valley orchard survey',
          imageCaption: 'Survey plat, 1884',
          featuredLinks: [
            { label: 'Explore 1880', to: '/time?year=1880' },
            { label: 'Open Tree', to: '/tree' },
          ],
        },
      },
    });
    const people = [makePerson({ id: 'p1', full_name: 'Ada Cedar', birth_year: 1852, death_year: 1924 })];

    const container = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={config} initialBundle={makeBundle(people)} baseUrl="/archive/">
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(container.textContent).toContain('Archival Folio');
    expect(container.querySelector('h1')?.textContent).toBe('The Cedar Valley Papers');
    expect(container.textContent).toContain('Letters, survey plats, and census ledgers from 1790 to 1960.');
    expect(container.textContent).toContain('1 person · 1852–1924');
    expect(container.textContent).toContain('Survey plat, 1884');
    const featuredNav = container.querySelector('nav[aria-label="Featured archive entry points"]');
    expect(featuredNav?.querySelector('a[href="/time?year=1880"]')?.textContent).toBe('Explore 1880');
    expect(featuredNav?.querySelector('a[href="/tree"]')?.textContent).toBe('Open Tree');
    const img = container.querySelector<HTMLImageElement>('.index-frontispiece-img');
    expect(img?.getAttribute('loading')).toBe('eager');
    expect(img?.getAttribute('alt')).toBe('Cedar Valley orchard survey');
  });

  it('simplifies era headers, supports progressive Filters popover, separates + Add Person, and renders living-safe story hooks (#89)', async () => {
    const place: Place = {
      id: 'plc_hingham',
      slug: 'hingham',
      name: 'Hingham',
      full_name: 'Hingham, Massachusetts',
      place_type: 'town',
      parent_id: null,
      lat: 42.24,
      lng: -70.89,
      historical_names: [],
      summary: '',
    };
    const pre1700People: Person[] = Array.from({ length: 8 }, (_, idx) =>
      makePerson({
        id: `pre_${idx}`,
        full_name: `Founder ${String(idx + 1).padStart(2, '0')} Alder`,
        birth_year: 1640 + idx,
        death_year: 1700 + idx,
        branch: 'alder',
        primary_place_id: idx === 0 ? 'plc_hingham' : null,
      })
    );
    const late1800People: Person[] = Array.from({ length: 20 }, (_, idx) =>
      makePerson({
        id: `late_${idx}`,
        full_name: `Heir ${String(idx + 1).padStart(2, '0')} Birch`,
        birth_year: 1850 + idx,
        death_year: 1920 + idx,
        branch: 'birch',
      })
    );
    const livingPerson = makePerson({
      id: 'liv_0',
      full_name: 'Jordan Alder',
      birth_year: 1995,
      is_living: true,
      branch: 'alder',
      event_count: 0,
    });
    const undatedPerson = makePerson({
      id: 'undated_0',
      full_name: 'Ezra Alder',
      birth_year: null,
      death_year: null,
      branch: 'alder',
    });
    const genKinship: ArchiveBundle['kinship'] = late1800People.map((p) => ({
      from: 'pre_0',
      to: p.id,
      relation: 'parent' as const,
    }));
    const bundle: ArchiveBundle = {
      ...makeBundle([...pre1700People, ...late1800People, livingPerson, undatedPerson], [place], genKinship),
      events: [
        {
          id: 'evt_pre_0',
          title: 'Sailed from Great Yarmouth to Hingham, Massachusetts',
          scope: 'personal',
          event_kind: 'residence_anchor',
          category: 'migration',
          edtf_date: '1655',
          display_date: '1655',
          year: 1655,
          time_min: 1655,
          time_max: 1655,
          place_id: 'plc_hingham',
          summary: '',
          participants: [{ person_id: 'pre_0', role: 'principal' }],
          sources: [],
        },
        {
          id: 'evt_liv_0',
          title: 'Private living career note that must not leak',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'career',
          edtf_date: '2020',
          display_date: '2020',
          year: 2020,
          time_min: 2020,
          time_max: 2020,
          place_id: 'plc_hingham',
          summary: '',
          participants: [{ person_id: 'liv_0', role: 'principal' }],
          sources: [],
        },
      ],
    };
    const config = parseKinloomConfig({
      site: {
        title: 'Alder & Birch Archive',
        familyName: 'Alder & Birch',
        gedcomSourceName: 'ALDER_89',
        description: 'Three centuries of orchards and timber across two coasts.',
      },
      branches: [
        { id: 'alder', label: 'Alder Line' },
        { id: 'birch', label: 'Birch Line' },
      ],
      defaultBranchId: 'alder',
    });

    const container = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={config} initialBundle={bundle} capabilities={{ canEdit: true }}>
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const bannerAddBtn = container.querySelector<HTMLButtonElement>(
      '.index-banner-head .index-add-person-btn'
    );
    expect(bannerAddBtn?.textContent?.trim()).toBe('+ Add Person');
    expect(container.querySelector('.index-filter-actions .index-add-person-btn')).toBeNull();

    const aboutToggle = container.querySelector<HTMLButtonElement>('.index-about-toggle');
    expect(aboutToggle?.textContent?.trim()).toBe('About this archive');
    expect(aboutToggle?.getAttribute('aria-expanded')).toBe('false');
    act(() => {
      aboutToggle?.click();
    });
    expect(aboutToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(aboutToggle?.textContent?.trim()).toBe('Hide info');
    expect(container.querySelector('.index-banner-about')?.classList.contains('is-open')).toBe(true);

    const filtersToggle = container.querySelector<HTMLButtonElement>('.index-filters-toggle-btn');
    const filtersPanel = container.querySelector<HTMLElement>('.index-filters-panel');
    expect(filtersToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(filtersPanel?.getAttribute('data-filters-open')).toBe('false');
    expect(filtersToggle?.querySelector('.index-filters-badge')).toBeNull();

    act(() => {
      filtersToggle?.click();
    });
    expect(filtersToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(filtersPanel?.getAttribute('data-filters-open')).toBe('true');

    const photosBtn = container.querySelector<HTMLButtonElement>('.index-media-filter-btn');
    act(() => {
      photosBtn?.click();
    });
    expect(filtersToggle?.querySelector('.index-filters-badge')?.textContent).toBe('1');
    expect(filtersToggle?.getAttribute('aria-label')).toBe('Filters (1 active)');

    const doneBtn = container.querySelector<HTMLButtonElement>('.index-filters-sheet-close');
    act(() => {
      doneBtn?.click();
    });
    expect(filtersToggle?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      filtersToggle?.click();
    });
    expect(filtersToggle?.getAttribute('aria-expanded')).toBe('true');
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(filtersToggle?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      filtersToggle?.click();
    });
    expect(filtersToggle?.getAttribute('aria-expanded')).toBe('true');
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(filtersToggle?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      container.querySelector<HTMLButtonElement>('.index-clear-btn')?.click();
    });
    expect(filtersToggle?.querySelector('.index-filters-badge')).toBeNull();

    // Generation view omits the redundant jump strip above collapsed generation rows
    expect(container.querySelector('nav[aria-label="Jump to generation"]')).toBeNull();
    expect(container.querySelector('[data-testid="frontispiece-guide-trigger"]')).toBeNull();
    expect(container.querySelector('#directory-groups-heading')?.classList.contains('visually-hidden')).toBe(
      true
    );

    const gen1Card = container.querySelector<HTMLDetailsElement>('#dir-sec-gen-1');
    const gen1Summary = gen1Card?.querySelector('summary');
    expect(gen1Summary?.querySelector('.index-group-title')?.textContent).toBe('Generation I');
    expect(gen1Summary?.querySelector('.index-group-count')?.textContent).toBe('9\u00A0people');
    expect(gen1Summary?.querySelector('.index-group-subtitle')?.textContent).toBe('1640-1647');
    expect(gen1Summary?.querySelector('.index-era-snapshot-link')).toBeNull();
    expect(gen1Card?.querySelector('.index-group-body')).toBeNull();

    await act(async () => {
      gen1Summary?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(gen1Card?.querySelector('.index-group-body .index-era-snapshot-link')?.textContent).toBe(
      '1644 snapshot →'
    );

    const hooks = [...container.querySelectorAll('#dir-sec-gen-1 .person-card-hook')].map(
      (el) => el.textContent
    );
    expect(hooks).toContain('Sailed from Great Yarmouth to Hingham, Massachusetts');
    expect(container.textContent).not.toContain('Private living career note that must not leak');

    const azBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'A-Z'
    );
    await act(async () => {
      azBtn?.click();
    });
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (container.querySelector('nav[aria-label="Jump to surname letter"]')) {
        break;
      }
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    const azJumpLinks = [
      ...container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Jump to surname letter"] a'),
    ];
    expect(azJumpLinks.map((a) => a.textContent)).toEqual(['A', 'B']);
    expect(container.querySelector('.jump-count')).toBeNull();
    expect(container.textContent).not.toContain('Private living career note that must not leak');

    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, 'IndexPage.module.css'), 'utf8');
    const jumpCss = readFileSync(resolve(here, '../components/atoms/DirectoryJumpStrip.module.css'), 'utf8');
    expect(css).toContain('@media (max-width: 640px)');
    expect(css).toContain('.index-toolbar-primary');
    expect(css).toContain('.index-filters-panel:global(.is-open)');
    expect(css).toContain('.person-card-hook');
    expect(css).toContain('--directory-inline-bleed: 12px;');
    expect(jumpCss).toContain('calc(-1 * var(--directory-inline-bleed, 16px))');
    expect(jumpCss).toContain('scrollbar-width: none;');
    expect(jumpCss).toContain('.jump-strip::-webkit-scrollbar');
    expect(jumpCss).toContain('@property --jump-fade-end');
    expect(jumpCss).toContain('animation-timeline: scroll(self inline);');
  });

  it('omits content-visibility virtualization on collapsible <details> groups, animates ::details-content cleanly, and closes mobile filters via backdrop scrim', () => {
    const config = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER' },
    });

    const smallPeople: Person[] = [
      makePerson({ id: 's1', full_name: 'Alice Alder', birth_year: 1750, death_year: 1810 }),
      makePerson({ id: 's2', full_name: 'Bram Alder', birth_year: 1850, death_year: 1920 }),
    ];
    const smallContainer = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={config}
          initialBundle={makeBundle(smallPeople, [], [{ from: 's1', to: 's2', relation: 'parent' }])}
        >
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const smallSections = [...smallContainer.querySelectorAll<HTMLElement>('.index-directory-section')];
    expect(smallSections.length).toBe(2);
    expect(smallSections.every((sec) => !sec.classList.contains('is-virtualized'))).toBe(true);

    // Mobile Filters backdrop opens with popover and closes on tap.
    expect(smallContainer.querySelector('.index-filters-backdrop')).toBeNull();
    const filtersToggle = smallContainer.querySelector<HTMLButtonElement>('.index-filters-toggle-btn');
    act(() => {
      filtersToggle?.click();
    });
    const backdrop = smallContainer.querySelector<HTMLElement>('.index-filters-backdrop');
    expect(backdrop).not.toBeNull();
    act(() => {
      backdrop?.click();
    });
    expect(filtersToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(smallContainer.querySelector('.index-filters-backdrop')).toBeNull();

    // Large archive (> 150 people) keeps collapsible <details> groups free of content-visibility: auto
    const largePeople: Person[] = Array.from({ length: 155 }, (_, i) =>
      makePerson({
        id: `lg_${i}`,
        full_name: `Relative ${i} Alder`,
        birth_year: i < 80 ? 1750 + (i % 40) : 1850 + (i % 40),
        death_year: i < 80 ? 1820 : 1920,
      })
    );
    const largeContainer = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={config}
          initialBundle={makeBundle(
            largePeople,
            [],
            largePeople.slice(80).map((p) => ({ from: 'lg_0', to: p.id, relation: 'parent' as const }))
          )}
        >
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const largeSections = [...largeContainer.querySelectorAll<HTMLElement>('.index-directory-section')];
    expect(largeSections.length).toBeGreaterThanOrEqual(2);
    expect(largeSections.every((sec) => !sec.classList.contains('is-virtualized'))).toBe(true);

    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, 'IndexPage.module.css'), 'utf8');
    expect(css).toContain(':global(html[data-theme="dark"]) .index-view-btn:global(.is-active)');
    expect(css).toContain('.index-group-card::details-content');
    expect(css).toContain('interpolate-size: allow-keywords;');
    expect(css).toContain('transition-behavior: allow-discrete;');
    expect(css).not.toContain('content-visibility: auto;');
    expect(css).toContain(':global(html[data-topbar-hidden="true"]) .index-directory-section');
    expect(css).toContain('scroll-margin-top: 64px;');
    expect(css).toContain('.index-filters-backdrop');
    expect(css).toContain('z-index: 45;');
    expect(css).toContain('touch-action: none;');
    expect(css).toContain('position: fixed;');
    expect(css).toContain('bottom: 0;');
    expect(css).toContain('z-index: 50;');
    expect(css).toContain('border-inline: none;');
    expect(css).toContain('border-bottom: none;');
  });

  it('toggles all collapsible groups via Expand all / Collapse all and restores state across beforeprint / afterprint', async () => {
    const config = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER' },
    });
    const people: Person[] = [
      makePerson({ id: 'g1', full_name: 'Alice Alder', birth_year: 1750, death_year: 1810 }),
      makePerson({ id: 'g2', full_name: 'Bram Alder', birth_year: 1820, death_year: 1890 }),
      makePerson({ id: 'liv', full_name: 'Sam Alder', birth_year: 1990, is_living: true, event_count: 0 }),
    ];
    const kinship: ArchiveBundle['kinship'] = [{ from: 'g1', to: 'g2', relation: 'parent' }];

    const container = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={config} initialBundle={makeBundle(people, [], kinship)}>
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const groups = [...container.querySelectorAll<HTMLDetailsElement>('details[data-directory-group]')];
    const toggleAllBtn = container.querySelector<HTMLButtonElement>('.index-directory-toggle-all');
    expect(groups.map((g) => g.id)).toEqual(['dir-sec-living', 'dir-sec-gen-2', 'dir-sec-gen-1']);
    expect(groups.every((g) => !g.open)).toBe(true);
    expect(toggleAllBtn?.textContent).toBe('Expand all');
    expect(toggleAllBtn?.getAttribute('aria-expanded')).toBe('false');

    // Expand all opens every group and updates aria-expanded
    act(() => {
      toggleAllBtn?.click();
    });
    expect(groups.every((g) => g.open)).toBe(true);
    expect(toggleAllBtn?.textContent).toBe('Collapse all');
    expect(toggleAllBtn?.getAttribute('aria-expanded')).toBe('true');

    // Collapse all closes every group and updates aria-expanded
    act(() => {
      toggleAllBtn?.click();
    });
    expect(groups.every((g) => !g.open)).toBe(true);
    expect(toggleAllBtn?.textContent).toBe('Expand all');
    expect(toggleAllBtn?.getAttribute('aria-expanded')).toBe('false');

    // Open one group manually before printing; beforeprint opens the rest and afterprint restores only previously closed groups
    await act(async () => {
      groups[1]?.querySelector<HTMLElement>('summary')?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(groups[0]?.open).toBe(false);
    expect(groups[1]?.open).toBe(true);
    expect(groups[2]?.open).toBe(false);
    expect(toggleAllBtn?.textContent).toBe('Expand all');
    expect(toggleAllBtn?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      window.dispatchEvent(new Event('beforeprint'));
    });
    expect(groups.every((g) => g.open)).toBe(true);
    expect(container.querySelectorAll('.person-card').length).toBe(2);
    expect(container.querySelectorAll('.living-row-item').length).toBe(1);

    act(() => {
      window.dispatchEvent(new Event('afterprint'));
    });
    expect(groups[0]?.open).toBe(false);
    expect(groups[1]?.open).toBe(true);
    expect(groups[2]?.open).toBe(false);
    expect(container.querySelectorAll('.person-card').length).toBe(1);
    expect(container.querySelectorAll('.living-row-item').length).toBe(0);
    expect(toggleAllBtn?.getAttribute('aria-expanded')).toBe('false');
  });

  it('locks html and body scroll while the mobile Filters bottom sheet is open (<= 768px) and restores on close', () => {
    const originalInnerWidth = window.innerWidth;
    const config = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER' },
    });
    const people: Person[] = [
      makePerson({ id: 'p1', full_name: 'Alice Alder', birth_year: 1750, death_year: 1810 }),
    ];

    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';

      const container = mountElement(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider siteConfig={config} initialBundle={makeBundle(people)}>
            <IndexPage />
          </ArchiveProvider>
        </MemoryRouter>
      );

      const filtersToggle = container.querySelector<HTMLButtonElement>('.index-filters-toggle-btn');
      expect(document.documentElement.style.overflow).toBe('');
      expect(document.body.style.overflow).toBe('');

      act(() => {
        filtersToggle?.click();
      });
      expect(document.documentElement.style.overflow).toBe('hidden');
      expect(document.body.style.overflow).toBe('hidden');

      const doneBtn = container.querySelector<HTMLButtonElement>('.index-filters-sheet-close');
      act(() => {
        doneBtn?.click();
      });
      expect(document.documentElement.style.overflow).toBe('');
      expect(document.body.style.overflow).toBe('');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    }
  });

  it('closes the mobile Filters sheet, unlocks scroll, removes backdrop, and clears dialog ARIA attributes when resized past 768px', () => {
    const originalInnerWidth = window.innerWidth;
    const config = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER' },
    });
    const people: Person[] = [
      makePerson({ id: 'p1', full_name: 'Alice Alder', birth_year: 1750, death_year: 1810 }),
    ];

    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';

      const container = mountElement(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider siteConfig={config} initialBundle={makeBundle(people)}>
            <IndexPage />
          </ArchiveProvider>
        </MemoryRouter>
      );

      const filtersToggle = container.querySelector<HTMLButtonElement>('.index-filters-toggle-btn');
      const filtersPanel = container.querySelector<HTMLDivElement>('.index-filters-panel');
      expect(filtersToggle).not.toBeNull();
      expect(filtersPanel).not.toBeNull();

      act(() => {
        filtersToggle?.click();
      });
      expect(filtersToggle?.getAttribute('aria-expanded')).toBe('true');
      expect(filtersPanel?.getAttribute('data-filters-open')).toBe('true');
      expect(filtersPanel?.getAttribute('role')).toBe('dialog');
      expect(filtersPanel?.getAttribute('aria-modal')).toBe('true');
      expect(container.querySelector('[data-filters-backdrop="true"]')).not.toBeNull();
      expect(document.documentElement.style.overflow).toBe('hidden');
      expect(document.body.style.overflow).toBe('hidden');

      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(filtersToggle?.getAttribute('aria-expanded')).toBe('false');
      expect(filtersPanel?.getAttribute('data-filters-open')).toBe('false');
      expect(document.documentElement.style.overflow).toBe('');
      expect(document.body.style.overflow).toBe('');
      expect(container.querySelector('[data-filters-backdrop="true"]')).toBeNull();
      expect(filtersPanel?.getAttribute('role')).toBeNull();
      expect(filtersPanel?.getAttribute('aria-modal')).toBeNull();

      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(filtersToggle?.getAttribute('aria-expanded')).toBe('false');
      expect(document.documentElement.style.overflow).toBe('');
      expect(document.body.style.overflow).toBe('');
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: originalInnerWidth,
      });
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    }
  });

  it('clears the GEDCOM export status timeout on unmount before 4,000 ms', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const config = parseKinloomConfig({
        site: { title: 'Birch Archive', familyName: 'Birch', gedcomSourceName: 'BIRCH' },
      });
      const people: Person[] = [
        makePerson({ id: 'p_clara', full_name: 'Clara Birch', birth_year: 1821, death_year: 1898 }),
      ];

      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-gedcom');
      const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      const container = mountElement(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider siteConfig={config} initialBundle={makeBundle(people)}>
            <IndexPage />
          </ArchiveProvider>
        </MemoryRouter>
      );

      const exportBtn = container.querySelector<HTMLButtonElement>('.index-export-link');
      await act(async () => {
        exportBtn?.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(container.querySelector('.index-export-status')?.textContent).toContain('Exported 1 relative');

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-gedcom');
      expect(container.querySelector('.index-export-status')?.textContent).toContain('Exported 1 relative');
      expect(vi.getTimerCount()).toBe(1);

      const mounted = mountedRoots.pop();
      expect(mounted).toBeDefined();
      act(() => {
        mounted?.root.unmount();
      });
      mounted?.container.remove();

      expect(vi.getTimerCount()).toBe(0);

      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels the previous GEDCOM export status timeout when a second export runs before 4,000 ms', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const config = parseKinloomConfig({
        site: { title: 'Birch Archive', familyName: 'Birch', gedcomSourceName: 'BIRCH' },
      });
      const people: Person[] = [
        makePerson({ id: 'p_clara', full_name: 'Clara Birch', birth_year: 1821, death_year: 1898 }),
      ];

      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-gedcom');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      const container = mountElement(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider siteConfig={config} initialBundle={makeBundle(people)}>
            <IndexPage />
          </ArchiveProvider>
        </MemoryRouter>
      );

      const exportBtn = container.querySelector<HTMLButtonElement>('.index-export-link');
      act(() => {
        exportBtn?.click();
      });
      expect(container.querySelector('.index-export-status')?.textContent).toBe('Preparing GEDCOM export…');
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(container.querySelector('.index-export-status')?.textContent).toContain(
        'Exported 1 relative to GEDCOM 7.0'
      );

      act(() => {
        vi.advanceTimersByTime(2500);
      });
      expect(container.querySelector('.index-export-status')?.textContent).toContain(
        'Exported 1 relative to GEDCOM 7.0'
      );

      await act(async () => {
        exportBtn?.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(vi.getTimerCount()).toBe(1);

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(container.querySelector('.index-export-status')?.textContent).toContain(
        'Exported 1 relative to GEDCOM 7.0'
      );

      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(container.querySelector('.index-export-status')).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('memoizes archive-invariant directory base and story hooks across search keystrokes and filter changes', () => {
    const place: Place = {
      id: 'plc_hud',
      slug: 'hudsonville',
      name: 'Hudsonville',
      full_name: 'Hudsonville, Michigan',
      place_type: 'town',
      parent_id: null,
      lat: 42.87,
      lng: -85.86,
      historical_names: [],
      summary: '',
    };
    const people: Person[] = [
      makePerson({
        id: 'p_henry',
        full_name: 'Henry Alder',
        birth_year: 1855,
        death_year: 1928,
        branch: 'alder',
        media_count: 1,
        primary_place_id: 'plc_hud',
      }),
      makePerson({
        id: 'p_clara',
        full_name: 'Clara Birch',
        birth_year: 1821,
        death_year: 1898,
        branch: 'birch',
        portrait_url: 'media/clara.jpg',
        media_count: 1,
      }),
      makePerson({
        id: 'p_living',
        full_name: 'Sam Alder',
        birth_year: 1991,
        is_living: true,
        branch: 'alder',
        event_count: 0,
      }),
    ];
    const baseEvents: ArchiveBundle['events'] = [
      {
        id: 'evt_henry',
        title: 'Cleared orchard homestead in Hudsonville',
        scope: 'personal',
        event_kind: 'residence_anchor',
        category: 'homestead',
        edtf_date: '1880',
        display_date: '1880',
        year: 1880,
        time_min: 1880,
        time_max: 1880,
        place_id: 'plc_hud',
        summary: '',
        participants: [{ person_id: 'p_henry', role: 'principal' }],
        sources: [],
      },
    ];
    let eventsReads = 0;
    const bundle: ArchiveBundle = {
      ...makeBundle(people, [place]),
      get events() {
        eventsReads += 1;
        return baseEvents;
      },
    };
    const config = parseKinloomConfig({
      site: { title: 'Alder & Birch Archive', familyName: 'Alder & Birch', gedcomSourceName: 'ALDER_BIRCH' },
      branches: [
        { id: 'alder', label: 'Alder Line' },
        { id: 'birch', label: 'Birch Line' },
      ],
      defaultBranchId: 'alder',
    });

    const archiveBaseSpy = vi.spyOn(peopleDirectoryModel, 'buildPeopleDirectoryArchiveBase');
    const modelSpy = vi.spyOn(peopleDirectoryModel, 'buildPeopleDirectoryModel');

    const container = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={config} initialBundle={bundle}>
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(archiveBaseSpy).toHaveBeenCalledTimes(1);
    const initialModelCallCount = modelSpy.mock.calls.length;
    expect(initialModelCallCount).toBeGreaterThanOrEqual(1);
    // All groups start collapsed, so story hook derivation and card subtrees are deferred until opened.
    const readsBeforeFirstExpand = eventsReads;
    expect(container.querySelectorAll('.person-card').length).toBe(0);

    act(() => {
      container.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.click();
    });
    expect(eventsReads).toBe(readsBeforeFirstExpand + 1);
    expect(container.textContent).toContain('Cleared orchard homestead in Hudsonville');

    // Simulate multiple search keystrokes
    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput).not.toBeNull();
    if (searchInput) {
      for (const nextValue of ['A', 'Al', 'Ald', 'Alder', '']) {
        setInputValue(searchInput, nextValue);
      }
    }

    // Switch branch filter
    const branchSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Filter by family branch"]'
    );
    if (branchSelect) {
      setSelectValue(branchSelect, 'birch');
      setSelectValue(branchSelect, 'all');
    }

    // Toggle With photos filter
    const photosBtn = container.querySelector<HTMLButtonElement>('.index-media-filter-btn');
    act(() => {
      photosBtn?.click();
    });
    act(() => {
      photosBtn?.click();
    });

    // Switch view between A–Z and By Era
    const azBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'A-Z'
    );
    const eraBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'By Generation'
    );
    act(() => {
      azBtn?.click();
    });
    act(() => {
      eraBtn?.click();
    });

    // Archive-invariant base (and its storyHooks scan) must have run only once across all interactions
    expect(archiveBaseSpy).toHaveBeenCalledTimes(1);
    expect(eventsReads).toBe(readsBeforeFirstExpand + 1);
    expect(modelSpy.mock.calls.length).toBeGreaterThan(initialModelCallCount);
    const firstBase = archiveBaseSpy.mock.results[0]?.value;
    for (const [callArg] of modelSpy.mock.calls) {
      expect(callArg.archiveBase).toBe(firstBase);
    }
    act(() => {
      container.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.click();
    });
    expect(container.textContent).toContain('Cleared orchard homestead in Hudsonville');
  });

  it('debounces ?q= URL updates during typing, flushes on blur/clear/filter change, and cancels stale timers on external navigation and unmount', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const config = parseKinloomConfig({
        site: {
          title: 'Alder & Birch Archive',
          familyName: 'Alder & Birch',
          gedcomSourceName: 'ALDER_BIRCH',
        },
        branches: [
          { id: 'alder', label: 'Alder Line' },
          { id: 'birch', label: 'Birch Line' },
        ],
        defaultBranchId: 'alder',
      });
      const people: Person[] = [
        makePerson({ id: 'p_gideon', full_name: 'Gideon Alder', birth_year: 1640, branch: 'alder' }),
        makePerson({ id: 'p_clara', full_name: 'Clara Birch', birth_year: 1821, branch: 'birch' }),
        makePerson({ id: 'p_henry', full_name: 'Henry Alder', birth_year: 1855, branch: 'alder' }),
      ];

      const container = mountElement(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider siteConfig={config} initialBundle={makeBundle(people)}>
            <IndexPage />
            <LocationEcho />
          </ArchiveProvider>
        </MemoryRouter>
      );

      const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
      const locationEcho = () => container.querySelector('[data-testid="location-echo"]')?.textContent;
      expect(searchInput).not.toBeNull();
      expect(locationEcho()).toBe('/');

      // Rapid typing updates controlled input immediately without mutating URL on each keystroke.
      if (searchInput) {
        for (const next of ['A', 'Al', 'Ald', 'Alder']) {
          setInputValue(searchInput, next);
          act(() => {
            vi.advanceTimersByTime(50);
          });
        }
      }
      expect(searchInput?.value).toBe('Alder');
      expect(locationEcho()).toBe('/');

      // Settling past debounce interval writes ?q= once.
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(locationEcho()).toBe('/?q=Alder');

      // Blurring flushes pending query immediately.
      if (searchInput) {
        act(() => {
          searchInput.focus();
        });
        setInputValue(searchInput, '  Clara  ');
        expect(locationEcho()).toBe('/?q=Alder');
        act(() => {
          searchInput.blur();
        });
      }
      expect(searchInput?.value).toBe('Clara');
      expect(locationEcho()).toBe('/?q=Clara');

      // External URL navigation cancels pending debounce timer so stale input never overwrites it.
      if (searchInput) {
        setInputValue(searchInput, 'Henry');
      }
      expect(locationEcho()).toBe('/?q=Clara');
      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="push-query-url"]')?.click();
      });
      expect(searchInput?.value).toBe('Gideon');
      expect(locationEcho()).toBe('/?q=Gideon');
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(searchInput?.value).toBe('Gideon');
      expect(locationEcho()).toBe('/?q=Gideon');

      // Non-search filter change flushes pending query atomically.
      if (searchInput) {
        setInputValue(searchInput, 'Birch');
      }
      const azBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'A-Z'
      );
      act(() => {
        azBtn?.click();
      });
      expect(locationEcho()).toBe('/?q=Birch&view=az');

      // Single-field clear flushes immediately.
      const clearQueryBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Clear search query"]'
      );
      act(() => {
        clearQueryBtn?.click();
      });
      expect(locationEcho()).toBe('/?view=az');

      // Unmounting clears pending debounce timers.
      act(() => {
        vi.advanceTimersByTime(0);
      });
      const baselineTimerCount = vi.getTimerCount();
      if (searchInput) {
        setInputValue(searchInput, 'Alder');
      }
      act(() => {
        vi.advanceTimersByTime(0);
      });
      expect(vi.getTimerCount()).toBe(baselineTimerCount + 1);
      const mounted = mountedRoots.pop();
      act(() => {
        mounted?.root.unmount();
      });
      mounted?.container.remove();
      expect(vi.getTimerCount()).toBe(baselineTimerCount);
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-opens matching groups during broad search while bounding initial mounted cards to 18 per section until expanded', () => {
    const config = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER' },
    });
    const historical40: Person[] = Array.from({ length: 40 }, (_, idx) =>
      makePerson({
        id: `hist_${idx}`,
        full_name: `Ancestor ${String(idx + 1).padStart(2, '0')} Alder`,
        birth_year: 1840 + (idx % 30),
        death_year: 1910 + (idx % 30),
      })
    );

    const container = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={config} initialBundle={makeBundle(historical40)}>
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput).not.toBeNull();
    if (searchInput) {
      setInputValue(searchInput, 'a');
    }

    const genSection = container.querySelector<HTMLDetailsElement>('#dir-sec-gen-1');
    expect(genSection?.open).toBe(true);
    expect(genSection?.querySelectorAll('.person-card').length).toBe(18);

    const showAllBtn = [...(genSection?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Show all 40'
    );
    expect(showAllBtn).toBeTruthy();

    act(() => {
      showAllBtn?.click();
    });
    expect(genSection?.querySelectorAll('.person-card').length).toBe(40);
  });

  it('discloses living relatives in private GEDCOM export, handles export failures, shows redacted-only public empty state, and hides utility bar when 0 public people exist', async () => {
    const config = parseKinloomConfig({
      site: { title: 'Birch Archive', familyName: 'Birch', gedcomSourceName: 'BIRCH' },
    });

    // 1. Public archive with only redacted Living people shows dedicated notice and hides dead utility bar
    const redactedOnlyBundle = makeBundle([
      makePerson({
        id: 'p_redacted',
        full_name: 'Living',
        is_living: true,
        birth_year: null,
        death_year: null,
      }),
    ]);
    const redactedContainer = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={config} initialBundle={redactedOnlyBundle}>
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(redactedContainer.textContent).toContain('No public profiles yet');
    expect(redactedContainer.textContent).not.toContain('No people match the active filters.');
    expect(redactedContainer.querySelector('.index-export-link')).toBeNull();

    // 2. Private archive with named living relative discloses confidential living count on tooltip & status
    const privateBundle = makeBundle([
      makePerson({
        id: 'p_living_named',
        full_name: 'Alex Birch',
        is_living: true,
        birth_year: 1992,
        death_year: null,
      }),
    ]);
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-private-ged');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const privateContainer = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={config} initialBundle={privateBundle}>
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const exportBtn = privateContainer.querySelector<HTMLButtonElement>('.index-export-link');
    expect(exportBtn?.title).toContain('includes 1 living, marked confidential; keep private');
    await act(async () => {
      exportBtn?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(privateContainer.querySelector('.index-export-status')?.textContent).toContain(
        'Exported 1 relative (including 1 living, marked confidential) to GEDCOM 7.0'
      );
    });

    // 3. Export failure reports error instead of falsely announcing success
    createUrlSpy.mockImplementationOnce(() => {
      throw new Error('Blob failed');
    });
    await act(async () => {
      exportBtn?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(privateContainer.querySelector('.index-export-status')?.textContent).toBe(
        'Unable to export GEDCOM right now. Try again.'
      );
    });

    // 4. Collapsing and re-opening a group while searching + print expand/restore
    const searchInput = privateContainer.querySelector<HTMLInputElement>('input[type="search"]');
    if (searchInput) {
      setInputValue(searchInput, 'Alex');
    }
    const livingGroup = privateContainer.querySelector<HTMLDetailsElement>('details[data-directory-group]');
    expect(livingGroup?.open).toBe(true);
    if (livingGroup) {
      act(() => {
        livingGroup.open = false;
        livingGroup.dispatchEvent(new Event('toggle'));
      });
      act(() => {
        livingGroup.open = true;
        livingGroup.dispatchEvent(new Event('toggle'));
      });
    }
    act(() => {
      window.dispatchEvent(new Event('beforeprint'));
    });
    if (livingGroup) {
      act(() => {
        livingGroup.open = false;
        livingGroup.dispatchEvent(new Event('toggle'));
      });
    }
    act(() => {
      window.dispatchEvent(new Event('afterprint'));
    });
  });
});
