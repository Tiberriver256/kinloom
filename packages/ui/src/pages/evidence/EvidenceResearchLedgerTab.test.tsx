import type { ArchiveBundle, KinloomSiteConfig, Person } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { EvidencePage } from '../EvidencePage.js';
import {
  collectConflictEvents,
  collectResearchLedgerEntries,
  collectUnverifiedEvents,
  computeEvidenceCitationMetrics,
  countResearchLedgerByStatus,
  filterAndSortSources,
  filterMediaItems,
  filterResearchLedgerEntries,
  filterUnverifiedEvents,
  parseInitialEvidenceTab,
  parseMediaKindFilterParam,
  parseResearchLedgerStatusParam,
} from './evidenceViewModel.js';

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
  vi.useRealTimers();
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

function makeBundle(people: Person[], buildMode: 'public' | 'private' = 'public'): ArchiveBundle {
  return {
    meta: {
      build_mode: buildMode,
      generated_at: '2026-01-01T00:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
      },
    },
    people,
    places: [],
    events: [],
    residence_spans: [],
    place_ancestors: {},
    sources: [],
    kinship: [],
    narratives: [],
    media: [],
  };
}

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Research Archive',
    familyName: 'Garcia Family',
    gedcomSourceName: 'GARCIA',
  },
});

const LocationReadout: React.FC = () => {
  const loc = useLocation();
  return <output data-testid="evidence-location">{`${loc.pathname}${loc.search}`}</output>;
};

describe('evidenceViewModel research ledger helpers', () => {
  it('parses ledger tab and status params safely', () => {
    expect(parseInitialEvidenceTab('ledger', null)).toBe('ledger');
    expect(parseResearchLedgerStatusParam('exhausted_online')).toBe('exhausted_online');
    expect(parseResearchLedgerStatusParam('offline_needed')).toBe('offline_needed');
    expect(parseResearchLedgerStatusParam('unresearched')).toBe('unresearched');
    expect(parseResearchLedgerStatusParam('invalid')).toBe('all');
    expect(parseResearchLedgerStatusParam(null)).toBe('all');
  });

  it('collects only deceased valid ledgers, enforces living privacy, sorts by priority, and filters', () => {
    expect(collectResearchLedgerEntries(null)).toEqual([]);

    const livingWithLedger = makePerson({
      id: 'per_living',
      full_name: 'Alex Garcia',
      is_living: true,
      extensions: {
        research_ledger: {
          status: 'exhausted_online',
          exhausted_searches: [{ repository: 'Private Repo' }],
        },
      },
    });
    const redactedPlaceholder = makePerson({
      id: 'per_redacted',
      full_name: 'Living',
      is_living: false,
      extensions: {
        research_ledger: { status: 'unresearched' },
      },
    });
    const noLedger = makePerson({
      id: 'per_plain',
      full_name: 'Sidney Jones',
      birth_year: 1850,
      death_year: 1920,
    });
    const unresearchedPerson = makePerson({
      id: 'per_unresearched',
      full_name: 'Clara Unresearched',
      extensions: {
        research_ledger: { status: 'unresearched' },
      },
    });
    const offlinePerson = makePerson({
      id: 'per_offline',
      full_name: 'Bram Offline',
      birth_year: 1820,
      extensions: {
        research_ledger: {
          status: 'offline_needed',
          negative_archives: ['County Courthouse Deed Vault'],
        },
      },
    });
    const exhaustedPerson = makePerson({
      id: 'per_exhausted',
      full_name: 'Zoe Exhausted',
      birth_year: 1795,
      death_year: 1861,
      extensions: {
        research_ledger: {
          status: 'exhausted_online',
          exhausted_searches: [
            {
              repository: 'Parish Register Index',
              query: 'Garzia 1790-1800',
              date_checked: '2026-02-14',
              notes: 'No baptism recorded in surviving pages.',
            },
            {
              repository: 'Minimal Repo',
            },
          ],
          ruled_out: ['Zoe Garza of Seville (died 1810)'],
          spelling_variants: ['Garzia', 'Garza'],
        },
      },
    });
    const documentedWithVariants = makePerson({
      id: 'per_documented',
      full_name: 'Arthur Documented',
      birth_year: 1810,
      death_year: 1888,
      has_primary_source: true,
      extensions: {
        research_ledger: {
          spelling_variants: ['Jons'],
        },
      },
    });

    const entries = collectResearchLedgerEntries(
      makeBundle([
        livingWithLedger,
        redactedPlaceholder,
        noLedger,
        unresearchedPerson,
        offlinePerson,
        exhaustedPerson,
        documentedWithVariants,
      ])
    );

    expect(entries.map((e) => e.person.id)).toEqual([
      'per_exhausted',
      'per_offline',
      'per_unresearched',
      'per_documented',
    ]);

    const counts = countResearchLedgerByStatus(entries);
    expect(counts).toEqual({
      exhausted_online: 1,
      offline_needed: 1,
      unresearched: 1,
      documented: 1,
    });

    expect(filterResearchLedgerEntries(entries, 'offline_needed', '').map((e) => e.person.id)).toEqual([
      'per_offline',
    ]);
    expect(filterResearchLedgerEntries(entries, 'all', 'Seville').map((e) => e.person.id)).toEqual([
      'per_exhausted',
    ]);
    expect(filterResearchLedgerEntries(entries, 'all', 'Deed Vault').map((e) => e.person.id)).toEqual([
      'per_offline',
    ]);
    expect(filterResearchLedgerEntries(entries, 'all', 'Jons').map((e) => e.person.id)).toEqual([
      'per_documented',
    ]);
    expect(filterResearchLedgerEntries(entries, 'all', 'nonexistent-query')).toEqual([]);

    // Null-bundle and query edge cases for shared evidence view-model helpers
    expect(collectConflictEvents(null)).toEqual([]);
    expect(collectUnverifiedEvents(null)).toEqual([]);
    expect(computeEvidenceCitationMetrics(null)).toEqual({
      detailedCitationCount: 0,
      linkedRecordScanCount: 0,
      sourceUsageCounts: new Map(),
    });
    expect(filterAndSortSources(null, 'x', new Map())).toEqual([]);
    expect(parseMediaKindFilterParam('portrait')).toBe('portrait');
    expect(parseMediaKindFilterParam('unknown')).toBe('all');
    expect(filterUnverifiedEvents([], 'query', new Map())).toEqual([]);
    expect(
      filterMediaItems(
        [
          {
            id: 'm1',
            kind: 'portrait',
            file: 'p.jpg',
            caption: 'Family Portrait',
            person_ids: [],
          },
        ],
        'portrait',
        'portrait'
      )
    ).toHaveLength(1);
    expect(
      filterMediaItems(
        [
          {
            id: 'm1',
            kind: 'portrait',
            file: 'p.jpg',
            caption: 'Family Portrait',
            person_ids: [],
          },
        ],
        'portrait',
        'unmatched'
      )
    ).toEqual([]);
  });
});

describe('EvidencePage Research Ledger tab', () => {
  it('renders a clean empty state when no research ledger entries are recorded', () => {
    const bundle = makeBundle([
      makePerson({ id: 'per_1', full_name: 'Sidney Jones', birth_year: 1840, death_year: 1910 }),
    ]);

    const container = mountElement(
      <MemoryRouter initialEntries={['/evidence?tab=ledger']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={bundle}>
          <EvidencePage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const ledgerTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((el) =>
      el.textContent?.includes('Research Ledger')
    );
    expect(ledgerTab?.textContent?.trim()).toBe('Research Ledger (0)');
    expect(ledgerTab?.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('No research ledger entries are recorded yet.');
    expect(container.querySelector('input[placeholder="Filter research ledger…"]')).toBeNull();
  });

  it('displays GPS negative evidence fields, filters by status and search, clears filters, and excludes living people', () => {
    vi.useFakeTimers();
    const people: Person[] = [
      makePerson({
        id: 'per_exhausted',
        slug: 'zhang-wei',
        full_name: 'Zhang Wei',
        birth_year: 1812,
        death_year: 1884,
        extensions: {
          research_ledger: {
            status: 'exhausted_online',
            exhausted_searches: [
              {
                repository: 'National Archives Online Catalog',
                query: 'Zhang Wei 1850-1870',
                date_checked: '2026-03-01',
                notes: 'Checked passenger lists with zero hits.',
              },
              {
                repository: 'Regional Gazette Index',
              },
            ],
            negative_archives: ['Provincial Tax Roll 1862'],
            ruled_out: ['Zhang Wei of Canton (born 1835)'],
            spelling_variants: ['Chang Wei', 'Cheung Wai'],
          },
        },
      }),
      makePerson({
        id: 'per_offline',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        birth_year: null,
        death_year: null,
        extensions: {
          research_ledger: {
            status: 'offline_needed',
          },
        },
      }),
      makePerson({
        id: 'per_partial_birth',
        slug: 'partial-birth',
        full_name: 'Clara Partial',
        birth_year: 1830,
        death_year: null,
        extensions: {
          research_ledger: {
            status: 'unresearched',
          },
        },
      }),
      makePerson({
        id: 'per_partial_death',
        slug: 'partial-death',
        full_name: 'David Partial',
        birth_year: null,
        death_year: 1899,
        extensions: {
          research_ledger: {
            status: 'unresearched',
          },
        },
      }),
      makePerson({
        id: 'per_living_hidden',
        slug: 'alex-garcia',
        full_name: 'Alex Garcia',
        is_living: true,
        extensions: {
          research_ledger: {
            status: 'exhausted_online',
            exhausted_searches: [{ repository: 'Should Never Appear' }],
          },
        },
      }),
    ];

    const container = mountElement(
      <MemoryRouter initialEntries={['/evidence']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={makeBundle(people, 'private')}>
          <EvidencePage />
          <LocationReadout />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const ledgerTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((el) =>
      el.textContent?.includes('Research Ledger')
    );
    expect(ledgerTab?.textContent?.trim()).toBe('Research Ledger (4)');

    act(() => {
      ledgerTab?.click();
    });

    expect(container.textContent).toContain('Research Ledger (4)');
    expect(container.textContent).toContain('Zhang Wei');
    expect(container.textContent).toContain('1812–1884');
    expect(container.textContent).toContain('National Archives Online Catalog');
    expect(container.textContent).toContain('Zhang Wei 1850-1870');
    expect(container.textContent).toContain('Checked 2026-03-01');
    expect(container.textContent).toContain('Checked passenger lists with zero hits.');
    expect(container.textContent).toContain('Provincial Tax Roll 1862');
    expect(container.textContent).toContain('Zhang Wei of Canton (born 1835)');
    expect(container.textContent).toContain('Chang Wei');
    expect(container.textContent).toContain('Sidney Jones');
    expect(container.textContent).toContain('Dates unknown');
    expect(container.textContent).toContain(
      'Status recorded with no specific repository searches listed yet.'
    );
    expect(container.textContent).not.toContain('Alex Garcia');
    expect(container.textContent).not.toContain('Should Never Appear');

    const statusGroup = container.querySelector('[aria-label="Filter research ledger by status"]');
    const statusButtons = Array.from(statusGroup?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const offlineBtn = statusButtons.find((btn) => btn.textContent?.includes('Offline needed (1)'));
    expect(offlineBtn).toBeDefined();

    act(() => {
      offlineBtn?.click();
    });
    expect(offlineBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('Research Ledger (1)');
    expect(container.textContent).toContain('Sidney Jones');
    expect(container.textContent).not.toContain('National Archives Online Catalog');
    expect(container.querySelector('[data-testid="evidence-location"]')?.textContent).toContain(
      'ledgerStatus=offline_needed'
    );

    const searchInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Filter research ledger by person, repository, or note"]'
    );
    expect(searchInput).not.toBeNull();
    if (searchInput) {
      setInputValue(searchInput, 'unmatched-term');
    }
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(container.textContent).toContain('No research ledger entries match your filter.');
    const clearBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Clear filters'
    );
    expect(clearBtn).toBeDefined();
    act(() => {
      clearBtn?.click();
    });

    expect(container.textContent).toContain('Research Ledger (4)');
    expect(container.textContent).toContain('Zhang Wei');
    expect(container.textContent).toContain('Sidney Jones');
    expect(container.textContent).toContain('1830–?');
    expect(container.textContent).toContain('?–1899');

    const allBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[aria-label="Filter research ledger by status"] button')
    ).find((btn) => btn.textContent?.includes('All (4)'));
    act(() => {
      allBtn?.click();
    });
    expect(allBtn?.getAttribute('aria-pressed')).toBe('true');
  });

  it('paginates research ledger entries beyond the initial batch size', () => {
    const manyPeople: Person[] = Array.from({ length: 26 }, (_, idx) =>
      makePerson({
        id: `per_batch_${idx}`,
        slug: `ancestor-${idx}`,
        full_name: `Ancestor ${String(idx + 1).padStart(2, '0')}`,
        birth_year: 1750 + idx,
        death_year: 1820 + idx,
        extensions: {
          research_ledger: {
            status: 'unresearched',
          },
        },
      })
    );

    const container = mountElement(
      <MemoryRouter initialEntries={['/evidence?tab=ledger']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={makeBundle(manyPeople)}>
          <EvidencePage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(container.textContent).toContain('Showing 24 of 26');
    const showMoreBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((btn) =>
      btn.textContent?.includes('Show more (2 remaining)')
    );
    expect(showMoreBtn).toBeDefined();

    act(() => {
      showMoreBtn?.click();
    });
    expect(container.textContent).toContain('Ancestor 26');
    expect(container.textContent).not.toContain('Show more');
  });
});
