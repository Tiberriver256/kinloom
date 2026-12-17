/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ArchiveBundle, ArchiveDataSource, KinloomSiteConfig, ReadingsBundle } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchivalMarkdown } from '../../components/ArchivalMarkdown.js';
import { SourceReaderDrawer } from '../../components/SourceReaderDrawer.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { useArchiveUi } from '../../context/ArchiveUiContext.js';
import { TreePage } from '../TreePage.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

if (typeof PointerEvent === 'undefined') {
  class FakePointerEvent extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  (globalThis as unknown as { PointerEvent: typeof FakePointerEvent }).PointerEvent = FakePointerEvent;
}

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Canvas Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_CANVAS_TEST',
  },
});

const { bundle: SAMPLE_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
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
  ],
  sources: [
    {
      id: 'src_book',
      citation: 'History of Ottawa County (1905)',
      source_type: 'published_history',
      author: 'C. Vance',
      has_primary_source: true,
    },
    {
      id: 'src_ledger',
      citation: 'Rush Creek Mill Ledger (1884)',
      source_type: 'vital_record',
      author: 'H. Alder',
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
      birth_edtf: '1855-03-14',
      death_edtf: '1932-11-02',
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
      lineage_group: 'descendant',
      birth_edtf: '1882-05-10',
      death_edtf: '1961-01-20',
      portrait_url: null,
    },
  ],
  events: [
    {
      id: 'evt_1880',
      title: '1880 Homestead',
      summary: 'Settled in Hudsonville.',
      event_kind: 'residence_anchor',
      scope: 'family',
      edtf_date: '1880-06-01',
      place_id: 'pl_hud',
      participants: [{ person_id: 'per_henry', role: 'head' }],
      sources: [{ source_id: 'src_book', confidence: 'high' }],
    },
  ],
  kinship: [
    { from: 'per_henry', to: 'per_clara', relation: 'spouse' },
    { from: 'per_henry', to: 'per_arthur', relation: 'parent' },
    { from: 'per_clara', to: 'per_arthur', relation: 'parent' },
  ],
});

const TWO_DOC_READINGS: ReadingsBundle = {
  version: 1,
  event_page_map: { evt_1880: { src_book: 1 } },
  documents: {
    src_book: {
      source_id: 'src_book',
      title: 'History of Ottawa County',
      author: 'C. Vance',
      provenance: 'Ottawa Historical Society',
      pdf_url: '/sources/ottawa.pdf',
      pdf_size_bytes: 1_500_000,
      pages: [
        {
          page: 1,
          label: 'Page 1',
          file: 'p1.txt',
          text: 'Henry Alder settled in Hudsonville in 1880.',
          image_url: '/sources/p1.jpg',
        },
        {
          page: 2,
          label: 'Page 2',
          file: 'p2.txt',
          text: 'Rush Creek timber shipments increased in 1884.',
          image_url: '/sources/p2.jpg',
        },
      ],
    },
    src_ledger: {
      source_id: 'src_ledger',
      title: 'Rush Creek Mill Ledger',
      author: 'H. Alder',
      provenance: 'Family Collection',
      pages: [
        {
          page: 1,
          label: 'Folio 1',
          file: 'l1.txt',
          text: 'June 1884: Delivered 400 board feet of pine.',
        },
      ],
    },
  },
};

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
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitForLazySelector<T extends Element = Element>(
  root: ParentNode,
  selector: string,
  timeoutMs = 2000
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  let el = root.querySelector<T>(selector);
  while (!el && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
    el = root.querySelector<T>(selector);
  }
  return el;
}

const OpenReaderOnMount: React.FC<{ sourceId?: string }> = ({ sourceId = 'src_book' }) => {
  const { openSourceReader } = useArchiveUi();
  useEffect(() => {
    openSourceReader({ sourceId, page: 1 });
  }, [openSourceReader, sourceId]);
  return null;
};

const LocationSearchProbe: React.FC<{ readonly onSearch: (search: string) => void }> = ({ onSearch }) => {
  const loc = useLocation();
  useEffect(() => {
    onSearch(loc.search);
  }, [loc.search, onSearch]);
  return null;
};

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

describe('TreePage canvas gestures, SourceReaderDrawer actions, and ArchivalMarkdown behavioral flows', () => {
  it('handles pointer drag pan, double-tap zoom, pinch zoom, wheel zoom, and zoom controls on TreePage diagram', async () => {
    const container = mountEl(
      <MemoryRouter initialEntries={['/tree?view=chart']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <TreePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    const viewportEl = container.querySelector('[aria-label*="family tree chart" i]') as HTMLElement | null;
    expect(viewportEl).not.toBeNull();
    if (viewportEl) {
      // Wheel zoom in & out
      act(() => {
        viewportEl.dispatchEvent(
          new WheelEvent('wheel', { deltaY: -100, clientX: 200, clientY: 150, bubbles: true })
        );
        viewportEl.dispatchEvent(
          new WheelEvent('wheel', { deltaY: 100, ctrlKey: true, clientX: 200, clientY: 150, bubbles: true })
        );
      });

      // Single-pointer drag pan
      act(() => {
        viewportEl.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 1,
            clientX: 100,
            clientY: 100,
            pointerType: 'mouse',
            bubbles: true,
          })
        );
      });
      act(() => {
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 1,
            clientX: 160,
            clientY: 140,
            pointerType: 'mouse',
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 1,
            clientX: 210,
            clientY: 170,
            pointerType: 'mouse',
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 1,
            clientX: 210,
            clientY: 170,
            pointerType: 'mouse',
            bubbles: true,
          })
        );
      });

      // Two-pointer pinch zoom
      act(() => {
        viewportEl.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 10,
            clientX: 100,
            clientY: 100,
            pointerType: 'touch',
            bubbles: true,
          })
        );
        viewportEl.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 11,
            clientX: 200,
            clientY: 100,
            pointerType: 'touch',
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 11,
            clientX: 280,
            clientY: 100,
            pointerType: 'touch',
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 11,
            clientX: 280,
            clientY: 100,
            pointerType: 'touch',
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 10,
            clientX: 100,
            clientY: 100,
            pointerType: 'touch',
            bubbles: true,
          })
        );
      });

      // Double-tap zoom on canvas
      act(() => {
        viewportEl.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 20,
            clientX: 150,
            clientY: 150,
            pointerType: 'touch',
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 20,
            clientX: 150,
            clientY: 150,
            pointerType: 'touch',
            bubbles: true,
          })
        );
        viewportEl.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 21,
            clientX: 152,
            clientY: 152,
            pointerType: 'touch',
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 21,
            clientX: 152,
            clientY: 152,
            pointerType: 'touch',
            bubbles: true,
          })
        );
      });
    }

    // Zoom control buttons (+ / - / Reset / Fit)
    const zoomBtns = Array.from(container.querySelectorAll('[aria-label="Chart zoom controls"] button'));
    for (const btn of zoomBtns) {
      act(() => {
        (btn as HTMLElement).click();
      });
      await flushUi();
    }
  });

  it('exercises SourceReaderDrawer multi-document switching, text downloads, copy, scan zoom, and load errors', async () => {
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => 'blob:reader'),
      writable: true,
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      writable: true,
      configurable: true,
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async () => {}) },
      configurable: true,
    });

    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: SAMPLE_BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => TWO_DOC_READINGS,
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

    const container = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE} dataSource={ds}>
          <OpenReaderOnMount />
          <SourceReaderDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    // Click download, copy, and document switch buttons
    for (const pattern of [/download/i, /copy/i, /rush creek mill ledger/i, /history of ottawa/i, /zoom/i]) {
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

    // Readings error state
    const errDs: ArchiveDataSource = {
      ...ds,
      loadReadings: async () => {
        throw new Error('HTTP 503 Service Unavailable');
      },
    };
    const errContainer = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE} dataSource={errDs}>
          <OpenReaderOnMount />
          <SourceReaderDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();
    expect(errContainer.textContent).toMatch(/unable to load|try again|source reader/i);
  });

  it('renders rich ArchivalMarkdown syntax including headings, lists, blockquotes, links, tables, and inline code', async () => {
    const markdown = [
      '# Alder Family Chronicle',
      '',
      '## Rush Creek Settlement',
      '',
      'Henry Alder settled in **Hudsonville** with *Clara Alder* and used `white pine` timber.',
      '',
      '> "Forty acres cleared along the south bank of Rush Creek."',
      '',
      '- First mill built in 1880',
      '- Second kiln added in 1884',
      '',
      '1. Survey parcel',
      '2. Record deed at [County Archive](https://example.test/deed)',
      '',
      '| Year | Output |',
      '| --- | --- |',
      '| 1880 | 200 cords |',
      '| 1884 | 400 cords |',
      '',
      '---',
      '',
      'See [History of Ottawa County](https://example.test/book) for full text.',
    ].join('\n');

    const mdContainer = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <ArchivalMarkdown markdown={markdown} />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();

    expect(mdContainer.textContent).toContain('Alder Family Chronicle');
    expect(mdContainer.textContent).toContain('Rush Creek Settlement');
    expect(mdContainer.querySelector('blockquote')?.textContent).toContain('Forty acres');
    expect(mdContainer.querySelectorAll('li').length).toBeGreaterThanOrEqual(4);
    expect(mdContainer.querySelector('a[href="https://example.test/deed"]')).not.toBeNull();
  });

  it('selects and resets dynamic focal person anchor via TreeAnchorPicker, TreeFocusDrawer, branch sync, minimap, and Mobile Roll', async () => {
    const multiBranchConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Multi-Branch Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ANCHOR_TEST',
      },
      branches: [
        { id: 'alder_line', label: 'Alder Line', supportsDirectMode: true },
        { id: 'mercer_line', label: 'Mercer Line', supportsDirectMode: false },
      ],
    });
    const { bundle: multiBranchBundle } = compileArchive({
      siteConfig: multiBranchConfig,
      mode: 'private',
      places: [],
      sources: [],
      events: [],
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
          branch: 'alder_line',
          birth_edtf: '1855',
          death_edtf: '1932',
          portrait_url: null,
        },
        {
          id: 'per_gideon',
          slug: 'gideon-mercer',
          full_name: 'Gideon Mercer',
          given_name: 'Gideon',
          surname: 'Mercer',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'collateral',
          branch: 'mercer_line',
          birth_edtf: '1860',
          death_edtf: '1930',
          portrait_url: null,
        },
        {
          id: 'per_clara',
          slug: 'clara-mercer',
          full_name: 'Clara Mercer',
          given_name: 'Clara',
          surname: 'Mercer',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'ancestor',
          branch: 'mercer_line',
          birth_edtf: '1888',
          death_edtf: '1964',
          portrait_url: null,
        },
        {
          id: 'per_jordan',
          slug: 'jordan-alder',
          full_name: 'Jordan Alder',
          given_name: 'Jordan',
          surname: 'Alder',
          alt_names: [],
          sex: 'U',
          is_living: true,
          lineage_group: 'descendant',
          branch: 'alder_line',
          birth_edtf: '1984-05-01',
          death_edtf: '',
          portrait_url: null,
        },
      ],
      kinship: [
        { from: 'per_gideon', to: 'per_clara', relation: 'parent' },
        { from: 'per_henry', to: 'per_jordan', relation: 'parent' },
        { from: 'per_clara', to: 'per_jordan', relation: 'parent' },
      ],
    });

    let latestSearch = '';

    const container = mountEl(
      <MemoryRouter initialEntries={['/tree?surface=diagram']}>
        <ArchiveProvider siteConfig={multiBranchConfig} initialBundle={multiBranchBundle}>
          <LocationSearchProbe
            onSearch={(s) => {
              latestSearch = s;
            }}
          />
          <TreePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    // Filter to alder_line first so choosing Jordan Alder (whose mother Clara is in mercer_line) clears branch filter
    const branchSelect = container.querySelector(
      'select[aria-label="Select family branch"]'
    ) as HTMLSelectElement | null;
    expect(branchSelect).not.toBeNull();
    if (branchSelect) {
      act(() => {
        branchSelect.value = 'alder_line';
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flushUi();
    }

    // Open TreeAnchorPicker and select Jordan Alder (named living person)
    const trigger = container.querySelector('button[aria-haspopup="dialog"]') as HTMLButtonElement | null;
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toContain('Trace from:');
    expect(trigger?.textContent).toContain('Default');
    act(() => {
      trigger?.click();
    });
    await flushUi();

    const anchorInput = container.querySelector(
      'input[placeholder="Trace ancestors from…"]'
    ) as HTMLInputElement | null;
    expect(anchorInput).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setter?.call(anchorInput, 'Jordan');
      anchorInput?.dispatchEvent(new Event('input', { bubbles: true }));
      anchorInput?.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushUi();

    const jordanOpt = Array.from(container.querySelectorAll('button[role="option"]')).find((b) =>
      b.textContent?.includes('Jordan Alder')
    ) as HTMLButtonElement | undefined;
    expect(jordanOpt).toBeDefined();
    act(() => {
      jordanOpt?.click();
    });
    await flushUi();

    // Verify URL sync, Direct Line mode, cleared branch filter, live announcement, canvas + minimap anchor markers
    expect(latestSearch).toBe('?surface=diagram&anchor=jordan-alder');
    expect(container.querySelector('main')?.getAttribute('data-mode')).toBe('spine');
    expect(branchSelect?.value).toBe('all');
    expect(container.querySelector('output.visually-hidden[aria-live="polite"]')?.textContent).toContain(
      'Switched to All Branches and traced ancestors from Jordan Alder.'
    );
    expect(container.querySelector('g[data-person-id="per_jordan"][data-anchor="true"]')).not.toBeNull();
    expect(container.querySelector('.tree-minimap-svg rect[data-anchor="true"]')).not.toBeNull();
    // Both Henry (alder_line) and Gideon (mercer_line grandfather) appear on Jordan's ancestor spine
    expect(container.querySelector('g[data-person-id="per_henry"]')).not.toBeNull();
    expect(container.querySelector('g[data-person-id="per_gideon"]')).not.toBeNull();

    // Click Clara Mercer on chart to open TreeFocusDrawer, then click "Trace ancestors from here"
    const claraNode = container.querySelector('g[data-person-id="per_clara"]') as SVGGElement | null;
    expect(claraNode).not.toBeNull();
    act(() => {
      claraNode?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushUi();

    const traceFromHereBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Trace ancestors from here'
    );
    expect(traceFromHereBtn).toBeDefined();
    act(() => {
      traceFromHereBtn?.click();
    });
    await flushUi();

    expect(latestSearch).toBe('?surface=diagram&anchor=clara-mercer&focus=clara-mercer');
    expect(container.querySelector('g[data-person-id="per_clara"][data-anchor="true"]')).not.toBeNull();
    expect(container.querySelector('g[data-person-id="per_gideon"]')).not.toBeNull();
    // Jordan is Clara's child, not ancestor, so Jordan is NOT a rank node on Clara's spine
    expect(container.querySelector('g[data-person-id="per_jordan"]')).toBeNull();
    expect(container.textContent).toContain('Spine anchor');

    // Reset to default via toolbar Reset button
    const resetBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Reset to default'
    );
    expect(resetBtn).toBeDefined();
    act(() => {
      resetBtn?.click();
    });
    await flushUi();

    expect(latestSearch).toBe('?surface=diagram&focus=clara-mercer');
    expect(container.querySelector('g[data-anchor="true"]')).toBeNull();

    // Keyboard navigation in TreeAnchorPicker: ArrowDown, ArrowUp, Enter, Escape, outside click, and branch-filter conflict clearing
    act(() => {
      trigger?.click();
    });
    await flushUi();
    const kbInput = container.querySelector(
      'input[placeholder="Trace ancestors from…"]'
    ) as HTMLInputElement | null;
    expect(kbInput).not.toBeNull();
    act(() => {
      kbInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      kbInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      kbInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flushUi();
    expect(latestSearch).toContain('anchor=');

    // Selecting an incompatible branch clears custom anchor cleanly
    if (branchSelect) {
      act(() => {
        branchSelect.value = 'alder_line';
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flushUi();
    }
    expect(latestSearch).toBe('?surface=diagram&branch=alder_line');

    // Open popover, type query with no matches, Escape clears query, second Escape closes popover
    act(() => {
      trigger?.click();
    });
    await flushUi();
    const escInput = container.querySelector(
      'input[placeholder="Trace ancestors from…"]'
    ) as HTMLInputElement | null;
    act(() => {
      setter?.call(escInput, 'NoMatchXYZ');
      escInput?.dispatchEvent(new Event('input', { bubbles: true }));
      escInput?.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushUi();
    expect(container.textContent).toContain('No matching people for');
    act(() => {
      escInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flushUi();
    act(() => {
      document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    await flushUi();
    expect(container.querySelector('div[role="dialog"]')).toBeNull();

    // Mobile Pedigree Roll (?surface=roll&anchor=clara-mercer) marks anchor with Spine anchor badge
    const rollMount = mountEl(
      <MemoryRouter initialEntries={['/tree?surface=roll&anchor=clara-mercer']}>
        <ArchiveProvider siteConfig={multiBranchConfig} initialBundle={multiBranchBundle}>
          <TreePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    expect(rollMount.querySelector('main')?.getAttribute('data-surface')).toBe('roll');
    expect(rollMount.querySelector('main')?.getAttribute('data-mode')).toBe('spine');
    const rollAnchorCard = await waitForLazySelector(
      rollMount,
      'button[data-person-id="per_clara"][data-anchor="true"]'
    );
    expect(rollAnchorCard).not.toBeNull();
    expect(rollAnchorCard?.textContent).toContain('Spine anchor');
  });

  it('pans TreePage chart via CanvasPanControls D-pad buttons and transfers/restores focus with TreeFocusDrawer', async () => {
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
      const container = mountEl(
        <MemoryRouter initialEntries={['/tree?surface=diagram&mode=full']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await flushUi();
      await flushUi();

      const mainEl = container.querySelector<HTMLElement>('main#main-content');
      expect(mainEl).not.toBeNull();

      const panUp = container.querySelector<HTMLButtonElement>('button[aria-label="Pan up"]');
      const panDown = container.querySelector<HTMLButtonElement>('button[aria-label="Pan down"]');
      const panLeft = container.querySelector<HTMLButtonElement>('button[aria-label="Pan left"]');
      const panRight = container.querySelector<HTMLButtonElement>('button[aria-label="Pan right"]');
      expect(panUp).not.toBeNull();
      expect(panDown).not.toBeNull();
      expect(panLeft).not.toBeNull();
      expect(panRight).not.toBeNull();

      // Pointerdown on D-pad does not initiate canvas dragging
      act(() => {
        panRight?.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 1,
            clientX: 100,
            clientY: 100,
            pointerType: 'mouse',
            bubbles: true,
          })
        );
      });
      expect(mainEl?.classList.contains('is-dragging')).toBe(false);

      const readPan = () => ({
        x: Number(mainEl?.getAttribute('data-pan-x') ?? '0'),
        y: Number(mainEl?.getAttribute('data-pan-y') ?? '0'),
      });

      const beforeRight = readPan();
      act(() => {
        panRight?.click();
      });
      const afterRight = readPan();
      expect(afterRight.x).toBeLessThan(beforeRight.x);

      act(() => {
        panLeft?.click();
      });
      const afterLeft = readPan();
      expect(afterLeft.x).toBeGreaterThan(afterRight.x);

      const beforeDown = readPan();
      act(() => {
        panDown?.click();
      });
      const afterDown = readPan();
      expect(afterDown.y).toBeLessThan(beforeDown.y);

      act(() => {
        panUp?.click();
      });
      const afterUp = readPan();
      expect(afterUp.y).toBeGreaterThan(afterDown.y);

      // Activating a person node via Enter moves focus into TreeFocusDrawer
      const personNode = container.querySelector<SVGGElement>('[data-person-id="per_henry"]');
      expect(personNode).not.toBeNull();
      act(() => {
        personNode?.focus();
        personNode?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await flushUi();

      const drawer = container.querySelector<HTMLElement>(
        'aside[aria-label="Lineage focus for Henry Alder"]'
      );
      expect(drawer).not.toBeNull();
      expect(drawer?.getAttribute('tabindex')).toBe('-1');
      expect(document.activeElement).toBe(drawer);

      // Pressing Escape dismisses the drawer and restores focus to the triggering person node
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      await flushUi();
      expect(container.querySelector('aside[aria-label="Lineage focus for Henry Alder"]')).toBeNull();
      expect(document.activeElement).toBe(personNode);

      // Activating a person node via Space moves focus into TreeFocusDrawer, and clicking Close restores focus
      act(() => {
        personNode?.focus();
        personNode?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        personNode?.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
      });
      await flushUi();

      const reopenedDrawer = container.querySelector<HTMLElement>(
        'aside[aria-label="Lineage focus for Henry Alder"]'
      );
      expect(reopenedDrawer).not.toBeNull();
      expect(document.activeElement).toBe(reopenedDrawer);

      const closeBtn = reopenedDrawer?.querySelector<HTMLButtonElement>(
        'button[aria-label="Clear focus — Esc"]'
      );
      expect(closeBtn).not.toBeNull();
      act(() => {
        closeBtn?.click();
      });
      await flushUi();
      expect(container.querySelector('aside[aria-label="Lineage focus for Henry Alder"]')).toBeNull();
      expect(document.activeElement).toBe(personNode);

      // Reopen via keyboard, dismiss via canvas background click, then focus via search:
      // stale drawerFocusRequestSeq must be reset so search focus does not steal focus to the drawer.
      act(() => {
        personNode?.focus();
        personNode?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await flushUi();
      const keyboardDrawer = container.querySelector<HTMLElement>(
        'aside[aria-label="Lineage focus for Henry Alder"]'
      );
      expect(keyboardDrawer).not.toBeNull();
      expect(document.activeElement).toBe(keyboardDrawer);

      act(() => {
        mainEl?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await flushUi();
      expect(container.querySelector('aside[aria-label="Lineage focus for Henry Alder"]')).toBeNull();

      const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
      expect(searchInput).not.toBeNull();
      const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      act(() => {
        searchInput?.focus();
        inputSetter?.call(searchInput, 'Henry');
        searchInput?.dispatchEvent(new Event('input', { bubbles: true }));
        searchInput?.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flushUi();
      const searchResultBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.includes('Henry Alder') && !b.closest('aside')
      );
      expect(searchResultBtn).toBeDefined();
      act(() => {
        searchResultBtn?.focus();
        searchResultBtn?.click();
      });
      await flushUi();

      const searchDrawer = container.querySelector<HTMLElement>(
        'aside[aria-label="Lineage focus for Henry Alder"]'
      );
      expect(searchDrawer).not.toBeNull();
      expect(document.activeElement).not.toBe(searchDrawer);
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it('tracks touch drags started directly on a person card past 8px without firing card selection, while stationary touch taps still select', async () => {
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const flushRaf = (): void => {
      while (rafQueue.length > 0) {
        const cb = rafQueue.shift();
        cb?.(performance.now());
      }
    };

    try {
      const container = mountEl(
        <MemoryRouter initialEntries={['/tree?surface=diagram&mode=full']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await flushUi();
      await flushUi();

      const mainEl = container.querySelector<HTMLElement>('main#main-content');
      const personCard = container.querySelector<SVGGElement>('.tree-node-card[data-person-id="per_henry"]');
      expect(mainEl).not.toBeNull();
      expect(personCard).not.toBeNull();

      const captureCalls: number[] = [];
      const releaseCalls: number[] = [];
      mainEl!.setPointerCapture = vi.fn((id: number) => {
        captureCalls.push(id);
      });
      mainEl!.releasePointerCapture = vi.fn((id: number) => {
        releaseCalls.push(id);
      });

      const readPan = () => ({
        x: Number(mainEl?.getAttribute('data-pan-x') ?? '0'),
        y: Number(mainEl?.getAttribute('data-pan-y') ?? '0'),
      });

      const startPan = readPan();

      // Touch drag starting directly on .tree-node-card moves past the 8px touch threshold
      act(() => {
        personCard!.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 11,
            pointerType: 'touch',
            clientX: 180,
            clientY: 220,
            bubbles: true,
          })
        );
      });
      // Capture must NOT fire before movement exceeds threshold so stationary taps keep native click targeting
      expect(captureCalls).toEqual([]);
      expect(mainEl?.classList.contains('is-dragging')).toBe(true);
      expect(mainEl?.classList.contains('is-panning')).toBe(false);

      act(() => {
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 11,
            pointerType: 'touch',
            clientX: 245,
            clientY: 270,
            bubbles: true,
          })
        );
        flushRaf();
      });

      expect(captureCalls).toEqual([11]);
      expect(mainEl?.classList.contains('is-panning')).toBe(true);
      const midPan = readPan();
      expect(midPan.x).toBeCloseTo(startPan.x + 65, 1);
      expect(midPan.y).toBeCloseTo(startPan.y + 50, 1);

      // Continuing the drag smoothly tracks further movement
      act(() => {
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 11,
            pointerType: 'touch',
            clientX: 290,
            clientY: 300,
            bubbles: true,
          })
        );
        flushRaf();
      });

      const endDragPan = readPan();
      expect(endDragPan.x).toBeCloseTo(startPan.x + 110, 1);
      expect(endDragPan.y).toBeCloseTo(startPan.y + 80, 1);

      // Pause briefly before lifting so the drag settles without flick inertia, then verify trailing click is suppressed
      await new Promise((resolve) => setTimeout(resolve, 75));
      act(() => {
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 11,
            pointerType: 'touch',
            clientX: 290,
            clientY: 300,
            bubbles: true,
          })
        );
        personCard!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(releaseCalls).toEqual([11]);
      expect(container.querySelector('aside[aria-label="Lineage focus for Henry Alder"]')).toBeNull();

      // After the post-drag reset tick, a stationary touch tap selects the card cleanly
      await flushUi();
      act(() => {
        personCard!.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 12,
            pointerType: 'touch',
            clientX: 180,
            clientY: 220,
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 12,
            pointerType: 'touch',
            clientX: 182,
            clientY: 221,
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 12,
            pointerType: 'touch',
            clientX: 182,
            clientY: 221,
            bubbles: true,
          })
        );
        personCard!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await flushUi();

      expect(captureCalls).toEqual([11]);
      expect(container.querySelector('aside[aria-label="Lineage focus for Henry Alder"]')).not.toBeNull();
    } finally {
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
    }
  });

  it('keeps two-finger pinch-zoom and double-tap zoom functional and guards ResizeObserver against mid-drag viewport jumps', async () => {
    const origMatchMedia = window.matchMedia;
    const origResizeObserver = globalThis.ResizeObserver;
    const resizeCallbacks: ResizeObserverCallback[] = [];
    class ControlledResizeObserver {
      private readonly cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        resizeCallbacks.push(cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      trigger(): void {
        this.cb([], this as unknown as ResizeObserver);
      }
    }
    globalThis.ResizeObserver = ControlledResizeObserver as unknown as typeof ResizeObserver;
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

    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const flushRaf = (): void => {
      while (rafQueue.length > 0) {
        const cb = rafQueue.shift();
        cb?.(performance.now());
      }
    };

    try {
      const container = mountEl(
        <MemoryRouter initialEntries={['/tree?surface=diagram&mode=full']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await flushUi();
      await flushUi();

      const mainEl = container.querySelector<HTMLElement>('main#main-content');
      expect(mainEl).not.toBeNull();
      Object.defineProperty(mainEl!, 'clientWidth', { configurable: true, value: 390 });
      Object.defineProperty(mainEl!, 'clientHeight', { configurable: true, value: 844 });
      mainEl!.setPointerCapture = vi.fn(() => {
        throw new DOMException('Synthetic pointer', 'NotFoundError');
      });
      mainEl!.releasePointerCapture = vi.fn(() => {
        throw new DOMException('Already released', 'NotFoundError');
      });

      const readTransform = () => ({
        zoom: Number(mainEl?.getAttribute('data-zoom') ?? '1'),
        panX: Number(mainEl?.getAttribute('data-pan-x') ?? '0'),
        panY: Number(mainEl?.getAttribute('data-pan-y') ?? '0'),
      });

      // 1. Two-finger pinch-zoom starting from a 1-finger touch drag scales zoom cleanly
      const beforePinch = readTransform();
      act(() => {
        mainEl!.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 21,
            pointerType: 'touch',
            clientX: 120,
            clientY: 300,
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 21,
            pointerType: 'touch',
            clientX: 135,
            clientY: 300,
            bubbles: true,
          })
        );
        mainEl!.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 22,
            pointerType: 'touch',
            clientX: 220,
            clientY: 300,
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 22,
            pointerType: 'touch',
            clientX: 300,
            clientY: 300,
            bubbles: true,
          })
        );
        flushRaf();
      });
      const afterPinch = readTransform();
      expect(afterPinch.zoom).toBeGreaterThan(beforePinch.zoom);

      // Fire ResizeObserver during active pinch/pan when panY is within [0, insets.top): pan.y must NOT jump
      const panBeforeResize = readTransform().panY;
      act(() => {
        for (const cb of resizeCallbacks) {
          cb([], {} as ResizeObserver);
        }
      });
      expect(readTransform().panY).toBe(panBeforeResize);

      // Also test active 1-finger drag with panY inside [0, insets.top) while ResizeObserver fires
      act(() => {
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 22,
            pointerType: 'touch',
            clientX: 300,
            clientY: 300,
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 21,
            pointerType: 'touch',
            clientX: 135,
            clientY: 300,
            bubbles: true,
          })
        );
      });
      await flushUi();

      // Drag so panY lands near 10 (between 0 and insets.top = 116) while still holding the pointer down
      const preDrag = readTransform();
      act(() => {
        mainEl!.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 25,
            pointerType: 'touch',
            clientX: 160,
            clientY: 200,
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 25,
            pointerType: 'touch',
            clientX: 160,
            clientY: 200 + (10 - preDrag.panY),
            bubbles: true,
          })
        );
        flushRaf();
      });
      const heldPanY = readTransform().panY;
      act(() => {
        for (const cb of resizeCallbacks) {
          cb([], {} as ResizeObserver);
        }
      });
      expect(readTransform().panY).toBe(heldPanY);

      act(() => {
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 25,
            pointerType: 'touch',
            clientX: 160,
            clientY: 200 + (10 - preDrag.panY),
            bubbles: true,
          })
        );
      });
      await flushUi();

      // 2. Double-tap on empty canvas toggles zoom
      const zoomBeforeDoubleTap = readTransform().zoom;
      act(() => {
        mainEl!.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 31,
            pointerType: 'touch',
            clientX: 160,
            clientY: 340,
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 31,
            pointerType: 'touch',
            clientX: 160,
            clientY: 340,
            bubbles: true,
          })
        );
        mainEl!.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerId: 32,
            pointerType: 'touch',
            clientX: 162,
            clientY: 341,
            bubbles: true,
          })
        );
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            pointerId: 32,
            pointerType: 'touch',
            clientX: 162,
            clientY: 341,
            bubbles: true,
          })
        );
      });
      expect(readTransform().zoom).not.toBe(zoomBeforeDoubleTap);
    } finally {
      window.matchMedia = origMatchMedia;
      globalThis.ResizeObserver = origResizeObserver;
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
    }
  });

  it('hides the 4-arrow D-pad on mobile CSS, keeps .tree-controls non-blocking around buttons, and reclaims mobile right safe inset', async () => {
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
      const primitivesCss = readFileSync(
        join(process.cwd(), 'packages/ui/src/components/CanvasSurfacePrimitives.module.css'),
        'utf8'
      );
      const treeCanvasCss = readFileSync(
        join(process.cwd(), 'packages/ui/src/components/tree/TreeCanvas.module.css'),
        'utf8'
      );

      // Wrapper containers let canvas touches pass through; only interactive buttons capture pointer events
      expect(primitivesCss).toMatch(/\.tree-controls\s*\{[^}]*pointer-events:\s*none;/s);
      expect(primitivesCss).toMatch(/\.canvas-pan-pad\s*\{[^}]*pointer-events:\s*none;/s);
      expect(primitivesCss).toMatch(
        /\.tree-controls\s*:global\(\.pill-btn\)\s*\{[^}]*pointer-events:\s*auto;/s
      );

      // Mobile portrait and landscape hide the 4-arrow D-pad completely
      const mobileBlock = primitivesCss.slice(primitivesCss.indexOf('@media (max-width: 768px)'));
      expect(mobileBlock).toMatch(/\.canvas-pan-pad\s*\{\s*display:\s*none;\s*\}/);
      expect(primitivesCss).toMatch(
        /@media \(pointer: coarse\) and \(max-height: 500px\)\s*\{\s*\.canvas-pan-pad\s*\{\s*display:\s*none;\s*\}\s*\}/
      );

      // Panning CSS keeps cursor feedback without stripping pointer-events from touched cards
      const panningRuleMatch = treeCanvasCss.match(
        /:global\(\.tree-page\.is-panning\)\s+\.tree-canvas\s+:global\(\.tree-node-card\)[^}]*\}/
      );
      expect(panningRuleMatch).not.toBeNull();
      expect(panningRuleMatch![0]).not.toContain('pointer-events: none');

      // Mobile Fit transform uses reclaimed 58px/64px right inset instead of legacy 152px D-pad reserve
      const container = mountEl(
        <MemoryRouter initialEntries={['/tree?surface=diagram&mode=full']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await flushUi();
      await flushUi();

      const mainEl = container.querySelector<HTMLElement>('main#main-content');
      const controlsEl = container.querySelector<HTMLElement>('.tree-controls');
      const stageEl = container.querySelector<HTMLElement>('.tree-stage');
      expect(mainEl).not.toBeNull();
      expect(controlsEl).not.toBeNull();
      expect(stageEl).not.toBeNull();

      Object.defineProperty(mainEl!, 'clientWidth', { configurable: true, value: 390 });
      Object.defineProperty(mainEl!, 'clientHeight', { configurable: true, value: 844 });
      controlsEl!.getBoundingClientRect = () =>
        ({
          width: 44,
          height: 224,
          top: 606,
          left: 336,
          right: 380,
          bottom: 830,
          x: 336,
          y: 606,
          toJSON: () => ({}),
        }) as DOMRect;

      const fitBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === 'Fit'
      );
      expect(fitBtn).toBeDefined();
      act(() => {
        fitBtn?.click();
      });

      const zoom = Number(mainEl!.getAttribute('data-zoom') ?? '0');
      const stageW = Number.parseFloat(stageEl!.style.width);
      // With reclaimed right inset (44 + 20 = 64px), safeW = 390 - 12 - 64 = 314px.
      // Legacy 152px reserve gave safeW = 390 - 12 - 152 = 226px (zoom would be capped at 226 / stageW).
      const legacyMaxZoom = 226 / stageW;
      expect(zoom).toBeGreaterThan(legacyMaxZoom);
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it('fits wide full family trees (>8,500px) inside a 390px mobile viewport without hitting the legacy 0.05 zoom clamp', async () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width') || query.includes('reduced-motion'),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;

    try {
      // Build a wide synthetic Alder/Mercer family with 40 siblings in one generation (> 9,000px diagram width)
      const widePeople = [
        {
          id: 'alder_root_f',
          slug: 'thomas-alder',
          full_name: 'Thomas Alder',
          given_name: 'Thomas',
          surname: 'Alder',
          alt_names: [],
          sex: 'M' as const,
          is_living: false,
          lineage_group: 'ancestor' as const,
          birth_edtf: '1830',
          death_edtf: '1902',
          portrait_url: null,
        },
        {
          id: 'mercer_root_m',
          slug: 'clara-mercer',
          full_name: 'Clara Mercer',
          given_name: 'Clara',
          surname: 'Mercer',
          alt_names: [],
          sex: 'F' as const,
          is_living: false,
          lineage_group: 'ancestor' as const,
          birth_edtf: '1833',
          death_edtf: '1908',
          portrait_url: null,
        },
        ...Array.from({ length: 40 }, (_, i) => ({
          id: `alder_sib_${i}`,
          slug: `alder-sibling-${i}`,
          full_name: `Sibling${i} Alder`,
          given_name: `Sibling${i}`,
          surname: 'Alder',
          alt_names: [],
          sex: (i % 2 === 0 ? 'M' : 'F') as 'M' | 'F',
          is_living: false,
          lineage_group: 'descendant' as const,
          birth_edtf: String(1855 + Math.floor(i / 2)),
          death_edtf: String(1925 + Math.floor(i / 2)),
          portrait_url: null,
        })),
      ];
      const wideKinship = [
        { from: 'alder_root_f', to: 'mercer_root_m', relation: 'spouse' as const },
        ...Array.from({ length: 40 }, (_, i) => [
          {
            from: 'alder_root_f',
            to: `alder_sib_${i}`,
            relation: 'parent' as const,
          },
          {
            from: 'mercer_root_m',
            to: `alder_sib_${i}`,
            relation: 'parent' as const,
          },
        ]).flat(),
      ];
      const { bundle: wideBundle } = compileArchive({
        siteConfig: SITE_CONFIG,
        mode: 'public',
        places: [],
        sources: [],
        people: widePeople,
        events: [],
        kinship: wideKinship,
        media: [],
        narratives: [],
      });

      const container = mountEl(
        <MemoryRouter initialEntries={['/tree?surface=diagram&mode=full']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={wideBundle}>
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await flushUi();
      await flushUi();

      const mainEl = container.querySelector<HTMLElement>('main#main-content');
      const controlsEl = container.querySelector<HTMLElement>('.tree-controls');
      const stageEl = container.querySelector<HTMLElement>('.tree-stage');
      expect(mainEl).not.toBeNull();
      expect(controlsEl).not.toBeNull();
      expect(stageEl).not.toBeNull();

      Object.defineProperty(mainEl!, 'clientWidth', { configurable: true, value: 390 });
      Object.defineProperty(mainEl!, 'clientHeight', { configurable: true, value: 844 });
      controlsEl!.getBoundingClientRect = () =>
        ({
          width: 44,
          height: 224,
          top: 606,
          left: 336,
          right: 380,
          bottom: 830,
          x: 336,
          y: 606,
          toJSON: () => ({}),
        }) as DOMRect;

      const fitBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === 'Fit'
      );
      expect(fitBtn).toBeDefined();
      act(() => {
        fitBtn?.click();
      });

      const zoom = Number(mainEl!.getAttribute('data-zoom') ?? '0');
      const stageW = Number.parseFloat(stageEl!.style.width);
      expect(stageW).toBeGreaterThan(8500);
      expect(zoom).toBeLessThan(0.05);
      expect(zoom).toBeGreaterThanOrEqual(0.02);
      // Rendered diagram width must fit cleanly inside the 390px phone safe viewport (314px) with zero clipping.
      expect(stageW * zoom).toBeLessThanOrEqual(314);
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });
});
