/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig, StoryManifestEntry } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoriesClient } from '../../adapters/storiesClient.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { StoriesPluginProvider } from './StoriesContext.js';
import { StoriesIndexPage } from './StoriesIndexPage.js';
import { useStoryUrlSync } from './StoryPlayerShared.js';
import * as storyDraftHelpers from './storyDraftHelpers.js';
import { clearStoredStoryDraft, saveStoredStoryDraft } from './storyDraftHelpers.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Synthetic Archive',
    familyName: 'Alder',
    gedcomSourceName: 'STORIES_INDEX_PERF_TEST',
  },
});

const { bundle: SAMPLE_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [],
  places: [],
  events: [],
  sources: [],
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

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

const UrlSyncProbe: React.FC<{
  readonly observed: number[];
  readonly onBindBump: (setter: React.Dispatch<React.SetStateAction<number>>) => void;
}> = ({ observed, onBindBump }) => {
  const [, setTick] = useState(0);
  useEffect(() => {
    onBindBump(setTick);
  }, [onBindBump]);
  const { initialIndex } = useStoryUrlSync('beat', 10, () => {});
  observed.push(initialIndex);
  return <span>{initialIndex}</span>;
};

describe('StoriesIndexPage draft memoization and StoryPlayerShared URL sync', () => {
  it('performs zero sessionStorage reads or JSON.parse calls during search typing and format filtering while staying reactive to draft saves', async () => {
    const formats: Array<'documentary' | 'scroll' | 'map'> = ['documentary', 'scroll', 'map'];
    const stories: StoryManifestEntry[] = Array.from({ length: 40 }, (_, i) => ({
      id: `st_${i}`,
      slug: `alder-story-${i}`,
      personId: 'per_sidney',
      personName: i % 2 === 0 ? 'Sidney Jones' : 'Zhang Wei',
      title: `Alder Mill Chronicle ${i}`,
      summary: `Synthetic archival summary ${i}.`,
      format: formats[i % 3]!,
      durationMs: i % 3 === 0 ? 60_000 : undefined,
      beatCount: 4,
      citationCount: 2,
      publishedAt: '2026-10-01T00:00:00.000Z',
    }));

    for (let i = 0; i < 10; i++) {
      saveStoredStoryDraft(`alder-story-${i}`, {
        title: `Edited Draft Title ${i}`,
        summary: `Edited draft summary ${i}`,
        beats: [{ id: 'b1', title: 'Ch 1', prose: 'Prose', caption: 'Cap', pullQuote: '' }],
      });
    }

    const client: StoriesClient = {
      listStories: async () => stories,
      getStory: async () => null,
    };

    const container = mountEl(
      <MemoryRouter initialEntries={['/stories']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <StoriesPluginProvider
            client={client}
            basePath="/stories"
            pageTitle="Family Stories"
            pageDescription="Synthetic stories."
          >
            <StoriesIndexPage />
          </StoriesPluginProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );

    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(container.querySelectorAll('[class*="story-draft-badge"]')).toHaveLength(10);
    expect(container.textContent).toContain('Edited Draft Title 0');

    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem');
    const loadDraftSpy = vi.spyOn(storyDraftHelpers, 'loadStoredStoryDraft');
    const hasDraftSpy = vi.spyOn(storyDraftHelpers, 'hasStoredStoryDraft');

    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput).not.toBeNull();
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

    for (const q of ['E', 'Ed', 'Edi', 'Edit', 'Edited']) {
      await act(async () => {
        if (searchInput) {
          inputSetter?.call(searchInput, q);
          searchInput.dispatchEvent(new Event('input', { bubbles: true }));
          searchInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
    }

    const docBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Documentary'
    );
    await act(async () => {
      docBtn?.click();
    });

    expect(getItemSpy).toHaveBeenCalledTimes(0);
    expect(loadDraftSpy).toHaveBeenCalledTimes(0);
    expect(hasDraftSpy).toHaveBeenCalledTimes(0);
    expect(container.querySelectorAll('[class*="story-draft-badge"]').length).toBeGreaterThan(0);

    // Clearing a stored draft refreshes the memoized draft overlay reactively
    await act(async () => {
      clearStoredStoryDraft('alder-story-0');
    });
    expect(container.textContent).not.toContain('Edited Draft Title 0');
  });

  it('keeps useStoryUrlSync initialIndex pure and stable across re-renders', async () => {
    const observed: number[] = [];
    let bump!: React.Dispatch<React.SetStateAction<number>>;

    const container = mountEl(
      <MemoryRouter initialEntries={['/stories/demo?beat=3']}>
        <UrlSyncProbe
          observed={observed}
          onBindBump={(setter) => {
            bump = setter;
          }}
        />
      </MemoryRouter>
    );

    await act(async () => {
      bump(1);
    });
    await act(async () => {
      bump(2);
    });

    expect(container.textContent).toBe('2');
    expect(observed.every((val) => val === 2)).toBe(true);
  });

  it('handles load errors with retry, empty format/search states, and storage events', async () => {
    let callCount = 0;
    const errClient: StoriesClient = {
      listStories: vi.fn(async () => {
        callCount += 1;
        if (callCount === 1) {
          throw new Error('Stories API offline');
        }
        if (callCount === 2) {
          throw 'string-failure';
        }
        return [
          {
            id: 'story_one',
            slug: 'single-cite-story',
            personId: 'p1',
            title: 'Single Source Story',
            summary: 'One documentary beat.',
            format: 'documentary' as const,
            beatCount: 1,
            citationCount: 1,
            durationMs: 0,
            publishedAt: '2026-01-01T00:00:00Z',
          },
        ];
      }),
      getStory: vi.fn(async () => null),
    };

    const container = mountEl(
      <MemoryRouter initialEntries={['/stories?format=map&q=zzz']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <StoriesPluginProvider
            client={errClient}
            basePath="/stories"
            pageTitle="Family Stories"
            pageDescription="Stories"
          >
            <StoriesIndexPage />
          </StoriesPluginProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );

    await vi.waitFor(() => {
      expect(container.textContent).toContain('Stories API offline');
    });
    const retryBtn1 = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Try again'
    );
    await act(async () => {
      retryBtn1?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain('Unable to load family stories right now.');
    });
    const retryBtn2 = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Try again'
    );
    await act(async () => {
      retryBtn2?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain('Clear search & filters');
    });
    // StorageEvent with matching key refreshes without crashing
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'kinloom:story-draft:single-cite-story' }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated-key' }));
    });
    const clearAllBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Clear search & filters'
    );
    await act(async () => {
      clearAllBtn?.click();
    });
    expect(container.textContent).toContain('Single Source Story');
    expect(container.textContent).toContain('1\u00A0source');

    // Empty format filter without search query
    const mapFilterBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Map')
    );
    await act(async () => {
      mapFilterBtn?.click();
    });
    expect(container.textContent).toContain('No Journey Map stories are available yet.');
  });
});
