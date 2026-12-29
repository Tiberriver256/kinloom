/** @vitest-environment jsdom */
import type { ArchiveBundle, ArchiveDataSource, KinloomSiteConfig, Person } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { IndexPage } from '../pages/IndexPage.js';
import { ArchiveLoadingState } from './ArchiveLoadingState.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mountedRoots: Array<{ root: Root; container: HTMLDivElement }> = [];

function mountElement(element: React.ReactElement): { root: Root; container: HTMLDivElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const entry = { root, container };
  mountedRoots.push(entry);
  act(() => {
    root.render(element);
  });
  return entry;
}

function unmountEntry(entry: { root: Root; container: HTMLDivElement }): void {
  const index = mountedRoots.indexOf(entry);
  if (index !== -1) {
    mountedRoots.splice(index, 1);
  }
  act(() => {
    entry.root.unmount();
  });
  entry.container.remove();
}

const TEST_SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Jones Family Archive',
    familyName: 'Jones',
    gedcomSourceName: 'JONES_ARCHIVE',
    description: 'Synthetic test archive for loading state verification.',
    url: 'https://archive.example.com',
  },
  branches: [],
  featuredLinks: [],
});

function makeSyntheticBundle(): ArchiveBundle {
  const person: Person = {
    id: 'person-sidney-jones',
    slug: 'sidney-jones-1892',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1892',
    death_edtf: '1971',
    portrait_url: null,
    birth_year: 1892,
    death_year: 1971,
    event_count: 1,
    media_count: 0,
    primary_place_id: null,
  };

  return {
    meta: {
      build_mode: 'public',
      generated_at: '2026-01-01T00:00:00Z',
      counts: {
        people: 1,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
      },
    },
    people: [person],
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

describe('ArchiveLoadingState', () => {
  it('stays hidden during the 120ms anti-flash window and reveals afterward with polite status', () => {
    vi.useFakeTimers();
    const { container } = mountElement(<ArchiveLoadingState />);

    const root = container.querySelector<HTMLElement>('[data-testid="archive-loading-state"]');
    const status = root?.querySelector<HTMLOutputElement>('output[aria-live="polite"]');
    expect(root?.getAttribute('aria-busy')).toBe('true');
    expect(root?.getAttribute('data-revealed')).toBe('false');
    expect(root?.className).not.toContain('is-revealed');
    expect(status?.tagName).toBe('OUTPUT');
    expect(status?.getAttribute('aria-live')).toBe('polite');
    expect(status?.textContent).toBe('');

    act(() => {
      vi.advanceTimersByTime(119);
    });
    expect(root?.getAttribute('data-revealed')).toBe('false');
    expect(status?.textContent).toBe('');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(root?.getAttribute('data-revealed')).toBe('true');
    expect(root?.className).toContain('is-revealed');
    expect(status?.textContent).toBe('Loading family archive…');
    expect(root?.querySelector('[data-testid="archive-loading-line"]')?.textContent).toBe(
      'Opening the family ledger…'
    );
  });

  it('rotates through all warm archival lines every 1.8s and cleans up timers on unmount', () => {
    vi.useFakeTimers();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const earlyEntry = mountElement(<ArchiveLoadingState />);
    expect(vi.getTimerCount()).toBe(1);
    unmountEntry(earlyEntry);
    expect(vi.getTimerCount()).toBe(0);

    const entry = mountElement(<ArchiveLoadingState />);
    const getLine = (): string =>
      entry.container.querySelector('[data-testid="archive-loading-line"]')?.textContent ?? '';

    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(getLine()).toBe('Opening the family ledger…');

    const expectedSequence = [
      'Dusting off the census rolls…',
      'Tracing the family branches…',
      'Unfolding the archival maps…',
      'Pulling portraits from the cedar chest…',
      'Arranging the family albums…',
      'Opening the family ledger…',
    ];

    for (const expectedLine of expectedSequence) {
      act(() => {
        vi.advanceTimersByTime(1800);
      });
      expect(getLine()).toBe(expectedLine);
    }

    expect(vi.getTimerCount()).toBe(1);
    unmountEntry(entry);
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('marks the woven-loom SVG and 3 portrait skeleton cards aria-hidden for assistive technology', () => {
    const { container } = mountElement(<ArchiveLoadingState />);

    const root = container.querySelector('[data-testid="archive-loading-state"]');
    const status = root?.querySelector('output[aria-live="polite"]');
    expect(status?.tagName).toBe('OUTPUT');
    expect(status?.getAttribute('aria-atomic')).toBe('true');

    const svg = root?.querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('focusable')).toBe('false');
    expect(svg?.querySelectorAll('path').length).toBe(4);

    const skeleton = root?.querySelector('.archive-loading-skeleton');
    expect(skeleton?.getAttribute('aria-hidden')).toBe('true');
    expect(skeleton?.querySelector('.archive-loading-filter-bar')).not.toBeNull();

    const cards = skeleton?.querySelectorAll('.archive-loading-card');
    expect(cards?.length).toBe(3);
    for (const card of cards ?? []) {
      expect(card.querySelector('.archive-loading-portrait-frame')).not.toBeNull();
      expect(card.querySelector('.archive-loading-text-title')).not.toBeNull();
      expect(card.querySelector('.archive-loading-text-meta')).not.toBeNull();
    }
  });

  it('renders inside IndexPage while loading without a bundle and disappears once the bundle loads', async () => {
    vi.useFakeTimers();

    type LoadArchiveResult = Awaited<ReturnType<ArchiveDataSource['loadArchive']>>;
    let resolveArchive: ((result: LoadArchiveResult) => void) | null = null;
    const deferredDataSource: ArchiveDataSource = {
      loadArchive: () =>
        new Promise<LoadArchiveResult>((resolve) => {
          resolveArchive = resolve;
        }),
      loadReadings: () => new Promise(() => {}),
      loadMediaChecklist: async () => [],
    };

    const { container } = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={TEST_SITE_CONFIG} dataSource={deferredDataSource}>
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(container.querySelector('[data-testid="archive-loading-state"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Sidney Jones');

    await act(async () => {
      await vi.dynamicImportSettled();
    });

    const pendingState = container.querySelector('[data-testid="archive-loading-state"]');
    expect(pendingState?.getAttribute('data-revealed')).toBe('false');

    act(() => {
      vi.advanceTimersByTime(120);
    });

    const revealedState = container.querySelector('[data-testid="archive-loading-state"]');
    expect(revealedState?.getAttribute('data-revealed')).toBe('true');
    expect(revealedState?.querySelector('[data-testid="archive-loading-line"]')?.textContent).toBe(
      'Opening the family ledger…'
    );

    await act(async () => {
      resolveArchive?.({ bundle: makeSyntheticBundle(), etag: '"v1"', notModified: false });
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="archive-loading-state"]')).toBeNull();
    expect(container.querySelector('details[data-directory-group]')).not.toBeNull();
    expect(container.textContent).toContain('Generation I');
    act(() => {
      container.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.click();
    });
    expect(container.textContent).toContain('Sidney Jones');
  });

  it('does not render ArchiveLoadingState inside IndexPage when initialBundle is already present', () => {
    const { container } = mountElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={TEST_SITE_CONFIG} initialBundle={makeSyntheticBundle()}>
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(container.querySelector('[data-testid="archive-loading-state"]')).toBeNull();
    expect(container.querySelector('details[data-directory-group]')).not.toBeNull();
    expect(container.textContent).toContain('Generation I');
    act(() => {
      container.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.click();
    });
    expect(container.textContent).toContain('Sidney Jones');
  });
});
