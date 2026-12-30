/** @vitest-environment jsdom */
import type {
  ArchiveBundle,
  DocumentaryStory,
  KinloomSiteConfig,
  MapStory,
  Person,
  ScrollStory,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHttpStoriesClient,
  createStaticStoriesClient,
  type StoriesClient,
} from '../adapters/storiesClient.js';
import { KinloomApp } from '../KinloomApp.js';
import {
  clampBeatIndex,
  filterStorySummaries,
  formatStoryClockMs,
  formatStoryDurationLabel,
  formatStoryFormatLabel,
  parseStoryFormatFilter,
  projectMapStops,
  resolveActiveWordIndex,
  resolveDocumentaryBeatAtTime,
  resolveStoryTotalDurationMs,
} from '../lib/storiesModel.js';
import { useStoriesPlugin } from './stories/StoriesContext.js';
import { resolveHalfOpenWordIndex, splitStoryProseParagraphs } from './stories/storyDraftHelpers.js';
import { createStoriesUiPlugin, STORIES_UI_PLUGIN_ID, storiesUiPlugin } from './storiesPlugin.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

async function waitForCondition(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for UI condition.`);
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Family Archive',
    familyName: 'Archive Example',
    gedcomSourceName: 'STORIES_UI_TEST',
  },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [
    {
      id: 'person-ada',
      slug: 'ada-lovelace',
      full_name: 'Ada Lovelace',
      given_name: 'Ada',
      surname: 'Lovelace',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1815-12-10',
      death_edtf: '1852-11-27',
      portrait_url: null,
    },
    {
      id: 'person-empty',
      slug: 'charles-babbage',
      full_name: 'Charles Babbage',
      given_name: 'Charles',
      surname: 'Babbage',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'direct_ancestor',
      birth_edtf: '1791-12-26',
      death_edtf: '1871-10-18',
      portrait_url: null,
    },
    {
      id: 'person-living',
      slug: 'living-descendant',
      full_name: 'Living',
      given_name: 'Living',
      surname: '',
      alt_names: [],
      sex: 'U',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '',
      death_edtf: '',
      portrait_url: null,
    },
  ],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const DOC_STORY: DocumentaryStory = {
  schemaVersion: 1,
  id: 'story-doc-1',
  slug: 'ada-engine-film',
  personId: 'person-ada',
  personName: 'Ada Lovelace',
  title: 'The Analytical Engine',
  summary: 'Timed visual documentary of the 1843 notes.',
  format: 'documentary',
  aspectRatio: '16:9',
  citations: [
    {
      id: 'c1',
      label: 'Scientific Memoirs (1843)',
      url: 'https://archive.example/memoirs',
      detail: 'Note G',
    },
  ],
  beats: [
    {
      id: 'b1',
      title: 'Opening Scene',
      startMs: 0,
      durationMs: 4000,
      dateLabel: '1843',
      placeLabel: 'London',
      narration: 'Ada Lovelace authored the first published algorithm.',
      caption: 'Caption One: 1843 London',
      media: { asset: 'https://archive.example/note-g.png', alt: 'Note G scan' },
      citationIds: ['c1'],
      wordTimestamps: [
        { word: 'Ada', startMs: 0, endMs: 500 },
        { word: 'Lovelace', startMs: 500, endMs: 1200 },
      ],
    },
    {
      id: 'b2',
      title: 'Closing Vision',
      startMs: 4000,
      durationMs: 5000,
      narration: 'She imagined machines weaving algebraic patterns.',
      caption: 'Caption Two: Symbolic weaving',
      citationIds: ['c1'],
    },
  ],
};

const PORTRAIT_AUDIO_STORY: DocumentaryStory = {
  ...DOC_STORY,
  id: 'story-doc-2',
  slug: 'ada-portrait-short',
  aspectRatio: '9:16',
  audio: {
    asset: 'https://archive.example/narration.mp3',
    durationMs: 9000,
  },
};

const FAST_AUTO_DOC_STORY: DocumentaryStory = {
  schemaVersion: 1,
  id: 'story-doc-fast',
  slug: 'fast-auto-doc',
  personId: 'person-ada',
  title: 'Quick Vignette',
  summary: 'Fast-advancing documentary without audio or citations.',
  format: 'documentary',
  aspectRatio: '16:9',
  citations: [],
  beats: [
    {
      id: 'fb1',
      title: 'Fast Beat One',
      startMs: 0,
      durationMs: 25,
      narration: 'First beat.',
      caption: 'Fast Caption 1',
      citationIds: ['missing-cite'],
    },
    {
      id: 'fb2',
      title: 'Fast Beat Two',
      startMs: 25,
      durationMs: 25,
      narration: 'Second beat.',
      caption: 'Fast Caption 2',
      citationIds: [],
    },
  ],
};

const SINGLE_BEAT_MINIMAL_DOC: DocumentaryStory = {
  schemaVersion: 1,
  id: 'story-doc-single',
  slug: 'single-beat-doc',
  personId: 'person-ada',
  title: 'Single Beat Film',
  summary: 'Single beat without personName.',
  format: 'documentary',
  aspectRatio: '16:9',
  citations: [{ id: 'c-plain', label: 'Plain Citation' }],
  beats: [
    {
      id: 'sb1',
      title: 'Only Scene',
      startMs: 0,
      durationMs: 15_000,
      narration: 'One archival scene.',
      caption: 'Only Caption',
      citationIds: ['c-plain'],
    },
  ],
};

const SCROLL_STORY: ScrollStory = {
  schemaVersion: 1,
  id: 'story-scroll-1',
  slug: 'ada-letters-scroll',
  personId: 'person-ada',
  personName: 'Ada Lovelace',
  title: 'Letters in Ink',
  summary: 'Scrollytelling archival chapter.',
  format: 'scroll',
  citations: [{ id: 'c1', label: 'Bodleian Correspondence' }],
  beats: [
    {
      id: 's1',
      key: 'start',
      title: 'Chapter One',
      dateLabel: '1833',
      body: 'Early correspondence with Charles Babbage.\n\nA second archival paragraph on the engine.',
      caption: 'Stage Caption One',
      pullQuote: 'That brain of mine is something more than merely mortal.',
      media: { asset: 'https://archive.example/letter.png', alt: 'Handwritten letter' },
      citationIds: ['c1'],
    },
    {
      id: 's2',
      key: 'end',
      title: 'Chapter Two',
      dateLabel: '1843',
      body: 'Publication of the annotated translation.',
      caption: 'Stage Caption Two',
      citationIds: ['c1'],
    },
  ],
};

const MAP_STORY: MapStory = {
  schemaVersion: 1,
  id: 'story-map-1',
  slug: 'ada-england-map',
  personId: 'person-ada',
  personName: 'Ada Lovelace',
  title: 'Across England',
  summary: 'Chronological places in Ada’s life.',
  format: 'map',
  citations: [{ id: 'c1', label: 'Estate Registers' }],
  beats: [
    {
      id: 'm1',
      title: 'London Birthplace',
      date: '1815',
      year: 1815,
      placeLabel: 'Piccadilly, London',
      coordinates: { lat: 51.509, lng: -0.141 },
      narrative: 'Born in Piccadilly, London.',
      caption: '1815 London',
      media: { asset: 'https://archive.example/piccadilly.png', alt: 'Piccadilly map' },
      citationIds: ['c1'],
    },
    {
      id: 'm2',
      title: 'Ockham Park',
      date: '1838',
      year: 1838,
      placeLabel: 'Ockham, Surrey',
      coordinates: { lat: 51.295, lng: -0.464 },
      narrative: 'Lived at Ockham Park in Surrey.',
      caption: '1838 Surrey',
      citationIds: ['c1'],
    },
  ],
};

const SINGLE_STOP_MAP_STORY: MapStory = {
  ...MAP_STORY,
  id: 'story-map-single',
  slug: 'single-stop-map',
  title: 'Single Place Map',
  beats: [MAP_STORY.beats[0]!],
};

const ContextOutsideProbe: React.FC = () => {
  useStoriesPlugin();
  return null;
};

const StoriesBasePathProbe: React.FC = () => {
  const { basePath } = useStoriesPlugin();
  return <div data-base={basePath} />;
};

describe('storiesModel and storiesClient helpers', () => {
  it('formats labels, durations, MM:SS clocks, URL filters, beat clocks, strict half-open word cues, and map projections', async () => {
    expect(parseStoryFormatFilter(null)).toBe('all');
    expect(parseStoryFormatFilter('unknown')).toBe('all');
    expect(parseStoryFormatFilter(' DOCUMENTARY ')).toBe('documentary');
    expect(parseStoryFormatFilter('scroll')).toBe('scroll');
    expect(parseStoryFormatFilter('map')).toBe('map');

    expect(formatStoryFormatLabel('documentary')).toBe('Documentary');
    expect(formatStoryFormatLabel('scroll')).toBe('Scroll Story');
    expect(formatStoryFormatLabel('map')).toBe('Journey Map');
    expect(formatStoryDurationLabel(undefined)).toBe('');
    expect(formatStoryDurationLabel(0)).toBe('');
    expect(formatStoryDurationLabel(15_000)).toBe('15s');
    expect(formatStoryDurationLabel(60_000)).toBe('1m');
    expect(formatStoryDurationLabel(95_000)).toBe('1m 35s');

    expect(formatStoryClockMs(undefined)).toBe('00:00');
    expect(formatStoryClockMs(-50)).toBe('00:00');
    expect(formatStoryClockMs(84_500)).toBe('01:24');

    expect(resolveStoryTotalDurationMs(DOC_STORY)).toBe(9000);
    expect(resolveStoryTotalDurationMs(PORTRAIT_AUDIO_STORY)).toBe(9000);

    expect(clampBeatIndex(-2, 3)).toBe(0);
    expect(clampBeatIndex(9, 3)).toBe(2);
    expect(clampBeatIndex(0, 0)).toBe(0);

    expect(resolveDocumentaryBeatAtTime(DOC_STORY, 1000)).toBe(0);
    expect(resolveDocumentaryBeatAtTime(DOC_STORY, 4500)).toBe(1);
    expect(resolveDocumentaryBeatAtTime(DOC_STORY, 99_999)).toBe(1);
    expect(resolveDocumentaryBeatAtTime({ ...DOC_STORY, beats: [] }, 0)).toBe(0);

    const firstWords = DOC_STORY.beats[0]?.wordTimestamps;
    expect(resolveActiveWordIndex(firstWords, 200)).toBe(0);
    expect(resolveActiveWordIndex(firstWords, 800)).toBe(1);
    expect(resolveActiveWordIndex(firstWords, 5000)).toBe(-1);
    expect(resolveActiveWordIndex(undefined, 0)).toBe(-1);

    // Strict half-open [startMs, endMs) boundary checks
    expect(resolveHalfOpenWordIndex(firstWords, 0)).toBe(0);
    expect(resolveHalfOpenWordIndex(firstWords, 500)).toBe(1);
    expect(resolveHalfOpenWordIndex(firstWords, 1200)).toBe(-1);
    expect(resolveHalfOpenWordIndex([{ word: 'Point', startMs: 400, endMs: 400 }], 400)).toBe(0);
    expect(splitStoryProseParagraphs('First paragraph.\n\nSecond paragraph.')).toEqual([
      'First paragraph.',
      'Second paragraph.',
    ]);

    const projected = projectMapStops(MAP_STORY.beats);
    expect(projected).toHaveLength(2);
    expect(projected[0]?.x).toBeGreaterThan(0);
    expect(projectMapStops([])).toEqual([]);
    const singleProjected = projectMapStops(SINGLE_STOP_MAP_STORY.beats);
    expect(singleProjected).toHaveLength(1);
    expect(singleProjected[0]?.x).toBe(320);

    const staticClient = createStaticStoriesClient({
      stories: [DOC_STORY, SINGLE_BEAT_MINIMAL_DOC, SCROLL_STORY, MAP_STORY],
    });
    const allSummaries = await staticClient.listStories();
    expect(filterStorySummaries(allSummaries, { format: 'map', personId: 'person-ada' })).toHaveLength(1);
    expect(filterStorySummaries(allSummaries, { personId: 'person-other' })).toEqual([]);
    expect(filterStorySummaries(allSummaries, { query: 'Analytical' })).toHaveLength(1);
    expect(filterStorySummaries(allSummaries, { query: 'Scrollytelling' })).toHaveLength(1);
    expect(filterStorySummaries(allSummaries, { query: 'Ada Lovelace' })).toHaveLength(3);
    expect(filterStorySummaries(allSummaries, { query: 'Journey Map' })).toHaveLength(1);
    expect(filterStorySummaries(allSummaries, { query: 'nonexistent-topic' })).toEqual([]);
  });

  it('loads stories over HTTP and handles non-OK or malformed payloads gracefully', async () => {
    const mockFetch: typeof fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith('stories-manifest.json')) {
        return new Response(
          JSON.stringify({
            version: 1,
            updatedAt: '2026-11-28T00:00:00.000Z',
            stories: [
              {
                id: 'story-doc-1',
                slug: 'ada-engine-film',
                personId: 'person-ada',
                title: 'The Analytical Engine',
                summary: 'Summary',
                format: 'documentary',
                beatCount: 2,
                citationCount: 1,
                publishedAt: '2026-11-28T00:00:00.000Z',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('ada-engine-film.story.json')) {
        return new Response(JSON.stringify(DOC_STORY), { status: 200 });
      }
      if (url.endsWith('corrupt.story.json')) {
        return new Response(JSON.stringify({ bad: true }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const client = createHttpStoriesClient({ baseUrl: 'https://archive.example', fetchImpl: mockFetch });
    const all = await client.listStories();
    expect(all).toHaveLength(1);
    expect(await client.listStories({ personId: 'person-other' })).toEqual([]);
    expect((await client.getStory('ada-engine-film'))?.slug).toBe('ada-engine-film');
    expect(await client.getStory('corrupt')).toBeNull();
    expect(await client.getStory('missing')).toBeNull();

    const failClient = createHttpStoriesClient({
      fetchImpl: (async () => new Response('err', { status: 500 })) as typeof fetch,
    });
    expect(await failClient.listStories()).toEqual([]);

    const badManifestClient = createHttpStoriesClient({
      fetchImpl: (async () => new Response(JSON.stringify({ version: 99 }), { status: 200 })) as typeof fetch,
    });
    expect(await badManifestClient.listStories()).toEqual([]);
  });
});

describe('storiesUiPlugin behavioral rendering', () => {
  let container: HTMLDivElement | null = null;
  let root: ReturnType<typeof createRoot> | null = null;

  afterEach(() => {
    window.sessionStorage.clear();
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    vi.restoreAllMocks();
  });

  async function renderAt(
    initialRoute: string,
    options: {
      readonly stories?: readonly (DocumentaryStory | ScrollStory | MapStory)[];
      readonly client?: StoriesClient;
      readonly basePath?: string;
      readonly pageTitle?: string;
      readonly pageDescription?: string;
    } = {}
  ): Promise<HTMLDivElement> {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const plugin = createStoriesUiPlugin({
      ...(options.client
        ? { client: options.client }
        : { staticStories: options.stories ?? [DOC_STORY, PORTRAIT_AUDIO_STORY, SCROLL_STORY, MAP_STORY] }),
      ...(options.basePath !== undefined ? { basePath: options.basePath } : {}),
      ...(options.pageTitle !== undefined ? { pageTitle: options.pageTitle } : {}),
      ...(options.pageDescription !== undefined ? { pageDescription: options.pageDescription } : {}),
    });
    await act(async () => {
      root?.render(
        <KinloomApp
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialEntries={[initialRoute]}
          plugins={[plugin]}
        />
      );
    });
    return container;
  }

  it('exports default storiesUiPlugin, supports disabled mode, and guards useStoriesPlugin outside provider', () => {
    expect(storiesUiPlugin.id).toBe(STORIES_UI_PLUGIN_ID);
    expect(storiesUiPlugin.status).toBe('active');
    const disabled = createStoriesUiPlugin({ enabled: false });
    expect(disabled.status).toBe('disabled');
    expect(disabled.routes).toBeUndefined();
    expect(disabled.slots).toBeUndefined();

    const tempDiv = document.createElement('div');
    const tempRoot = createRoot(tempDiv);
    expect(() => {
      act(() => {
        tempRoot.render(<ContextOutsideProbe />);
      });
    }).toThrow('useStoriesPlugin must be used inside a KinloomApp');
    act(() => {
      tempRoot.unmount();
    });
  });

  it('renders Family Stories in personDetail slot, handles errors, singular counts, and living redaction', async () => {
    const adaDom = await renderAt('/person/ada-lovelace', {
      basePath: '/stories///',
      stories: [SINGLE_BEAT_MINIMAL_DOC],
    });
    await waitForCondition(() => (adaDom.textContent ?? '').includes('Family Stories'));
    expect(adaDom.textContent).toContain('Single Beat Film');
    expect(adaDom.textContent).toContain('1\u00A0beat');
    expect(adaDom.textContent).toContain('15s');
    expect(adaDom.textContent).toContain('Open story');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const livingDom = await renderAt('/person/living-descendant');
    await waitForCondition(() => (livingDom.textContent ?? '').includes('Living'));
    expect(livingDom.querySelector('main')?.textContent).not.toContain('Family Stories');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const emptyDom = await renderAt('/person/charles-babbage');
    await waitForCondition(() => (emptyDom.textContent ?? '').includes('Charles Babbage'));
    expect(emptyDom.querySelector('main')?.textContent).not.toContain('Family Stories');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const errClient: StoriesClient = {
      listStories: async () => {
        throw new Error('network down');
      },
      getStory: async () => {
        throw new Error('network down');
      },
    };
    const errPersonDom = await renderAt('/person/ada-lovelace', { client: errClient });
    await waitForCondition(() => (errPersonDom.textContent ?? '').includes('Ada Lovelace'));
    expect(errPersonDom.querySelector('main')?.textContent).not.toContain('Family Stories');
  });

  it('renders /stories index with URL-serialized format & search filters, Clear search, curly quotes, and error/empty states', async () => {
    const dom = await renderAt('/stories?format=map', {
      stories: [SINGLE_BEAT_MINIMAL_DOC, MAP_STORY],
      pageTitle: 'Custom Stories',
      pageDescription: 'Curated archive tales.',
    });
    await waitForCondition(() => (dom.textContent ?? '').includes('Across England'));
    expect(dom.textContent).toContain('Custom Stories');
    expect(dom.textContent).toContain('Curated archive tales.');
    expect(dom.textContent).not.toContain('Single Beat Film');

    // Switch back to All Formats -> clears ?format param and shows both stories
    const allBtn = Array.from(dom.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('All Formats')
    );
    await act(async () => {
      allBtn?.click();
    });
    expect(dom.textContent).toContain('1\u00A0beat · 15s · 1\u00A0source');
    expect(dom.textContent).toContain('Open story →');
    expect(dom.textContent).toContain('About Ada Lovelace · Open →');

    // Search query filters live with curly quotes and offers Clear search on no match
    const searchInput = dom.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput).not.toBeNull();
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      if (searchInput) {
        inputSetter?.call(searchInput, 'unmatched-story');
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        searchInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(dom.textContent).toContain('No stories match \u201Cunmatched-story\u201D');
    const clearSearchBtn = Array.from(dom.querySelectorAll('button')).find(
      (b) => b.textContent === 'Clear search'
    );
    await act(async () => {
      clearSearchBtn?.click();
    });
    expect(dom.textContent).toContain('Single Beat Film');

    // Scroll Story filter has 0 stories -> format-specific empty state
    const scrollBtn = Array.from(dom.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Scroll Story')
    );
    await act(async () => {
      scrollBtn?.click();
    });
    expect(dom.textContent).toContain('No Scroll Story stories are available yet.');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const errClient: StoriesClient = {
      listStories: async () => {
        throw new Error('offline');
      },
      getStory: async () => {
        throw new Error('offline');
      },
    };
    const errIndexDom = await renderAt('/stories', { client: errClient });
    await waitForCondition(() => (errIndexDom.textContent ?? '').includes('Unable to load family stories'));
    expect(errIndexDom.textContent).toContain('offline');
    expect(errIndexDom.textContent).toContain('Try again');
    expect(errIndexDom.textContent).not.toContain('kinloom stories publish');
    expect(errIndexDom.textContent).not.toContain('`');
  });

  it('plays, auto-advances, cycles playback rate (1x/1.25x/1.5x), clicks word & transcript cues, scrubs off-axis, and handles audio errors in Documentary player', async () => {
    let mqListener: ((e: MediaQueryListEvent) => void) | null = null;
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: (_ev: string, cb: (e: MediaQueryListEvent) => void) => {
          mqListener = cb;
        },
        removeEventListener: vi.fn(),
      })),
    });

    try {
      const dom = await renderAt('/stories/ada-engine-film');
      await waitForCondition(() => (dom.textContent ?? '').includes('Opening Scene'));
      expect(dom.textContent).toContain('Caption One: 1843 London');
      expect(dom.textContent).toContain('Scientific Memoirs (1843)');
      expect(dom.textContent).toContain('00:00\u00A0/\u00A000:09');

      // Optically centered Play polygon check (+16.67% shift -> 5,2.8 14,8 5,13.2)
      const mainPlayBtn = Array.from(dom.querySelectorAll('button')).find((b) => b.textContent === 'Play');
      expect(mainPlayBtn?.querySelector('polygon')?.getAttribute('points')).toBe('5,2.8 14,8 5,13.2');

      // Cycle playback rate pill 1× -> 1.25× -> 1.5× -> 1×
      const rateBtn = dom.querySelector<HTMLButtonElement>('button[aria-label^="Playback speed"]');
      expect(rateBtn?.textContent).toBe('1×');
      await act(async () => {
        rateBtn?.click();
      });
      expect(rateBtn?.textContent).toBe('1.25×');
      await act(async () => {
        rateBtn?.click();
      });
      expect(rateBtn?.textContent).toBe('1.5×');
      await act(async () => {
        rateBtn?.click();
      });
      expect(rateBtn?.textContent).toBe('1×');

      // Clicking a synchronized word cue seeks directly to that word's timestamp
      const wordButtons = dom.querySelectorAll<HTMLButtonElement>('button[data-word-start-ms]');
      expect(wordButtons.length).toBeGreaterThanOrEqual(2);
      await act(async () => {
        wordButtons[1]?.click();
      });
      expect(wordButtons[1]?.className).toContain('doc-word-active');

      // Clicking an Interactive Oral History Transcript cue jumps to beat 2
      const cueButtons = dom.querySelectorAll<HTMLButtonElement>('button[data-cue-start-ms]');
      expect(cueButtons).toHaveLength(2);
      await act(async () => {
        cueButtons[1]?.click();
      });
      expect(dom.textContent).toContain('00:04\u00A0/\u00A000:09');

      await act(async () => {
        mqListener?.({ matches: true } as MediaQueryListEvent);
      });

      const prevBtn = Array.from(dom.querySelectorAll('button')).find((b) => b.textContent === 'Previous');
      await act(async () => {
        prevBtn?.click();
      });
      expect(dom.textContent).toContain('00:00\u00A0/\u00A000:09');

      const nextBtn = Array.from(dom.querySelectorAll('button')).find((b) => b.textContent === 'Next');
      await act(async () => {
        nextBtn?.click();
      });
      expect(dom.textContent).toContain('Closing Vision');

      const beat1Btn = dom.querySelector('button[aria-label*="Jump to beat 1"]') as HTMLButtonElement | null;
      await act(async () => {
        beat1Btn?.click();
      });

      // Off-axis pointer-capture scrubbing & range input seek on documentary timeline
      const rangeInput = dom.querySelector<HTMLInputElement>('input[type="range"]');
      const scrubWrap = rangeInput?.parentElement as HTMLElement | null;
      expect(rangeInput?.getAttribute('aria-valuetext')).toBe('0 seconds of 9 seconds');
      if (scrubWrap && rangeInput) {
        vi.spyOn(scrubWrap, 'getBoundingClientRect').mockReturnValue({
          left: 0,
          top: 0,
          width: 100,
          height: 44,
          right: 100,
          bottom: 44,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
        const captured = new Set<number>();
        scrubWrap.setPointerCapture = (id: number) => captured.add(id);
        scrubWrap.hasPointerCapture = (id: number) => captured.has(id);
        scrubWrap.releasePointerCapture = (id: number) => captured.delete(id);

        await act(async () => {
          scrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              pointerId: 1,
              pointerType: 'mouse',
              button: 2,
              clientX: 60,
            })
          );
          scrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              pointerId: 2,
              pointerType: 'touch',
              button: 0,
              clientX: 50,
            })
          );
          scrubWrap.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 2,
              clientX: 80,
              clientY: -120,
            })
          );
          scrubWrap.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 99,
              clientX: 10,
            })
          );
          scrubWrap.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2 }));
          scrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, button: 0, clientX: 20 })
          );
          scrubWrap.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 3 }));
        });
        expect(rangeInput.getAttribute('aria-valuetext')).toBe('1 second of 9 seconds');

        const rangeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        await act(async () => {
          rangeSetter?.call(rangeInput, '0');
          rangeInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(rangeInput.getAttribute('aria-valuetext')).toBe('0 seconds of 9 seconds');
      }

      // Keyboard ArrowLeft / ArrowRight / c / Space + ignored input/button target
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      });
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      });

      const input = document.createElement('input');
      dom.appendChild(input);
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
      input.remove();

      await act(async () => {
        mainPlayBtn?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
      });
      expect(dom.textContent).toContain('Play');

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c' }));
      });
      const docStage = dom.querySelector('section[aria-label^="Documentary stage:"]');
      expect(docStage?.textContent).not.toContain('Caption One: 1843 London');

      const capBtn = Array.from(dom.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Show Captions')
      );
      await act(async () => {
        capBtn?.click();
      });
      expect(docStage?.textContent).toContain('Caption One: 1843 London');

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));
      });
      expect(dom.textContent).toContain('Pause');
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));
      });
      expect(dom.textContent).toContain('Play');

      act(() => {
        root?.unmount();
      });
      container?.remove();

      const fastDom = await renderAt('/stories/fast-auto-doc', { stories: [FAST_AUTO_DOC_STORY] });
      await waitForCondition(() => (fastDom.textContent ?? '').includes('Fast Beat One'));
      expect(fastDom.textContent).not.toContain('Sources & Citations');
      const playBtn = Array.from(fastDom.querySelectorAll('button')).find((b) => b.textContent === 'Play');
      await act(async () => {
        playBtn?.click();
      });
      await waitForCondition(() => (fastDom.textContent ?? '').includes('Fast Beat Two'));
      await waitForCondition(() => (fastDom.textContent ?? '').includes('Play'));

      act(() => {
        root?.unmount();
      });
      container?.remove();

      const portraitDom = await renderAt('/stories/ada-portrait-short');
      await waitForCondition(() => (portraitDom.textContent ?? '').includes('Opening Scene'));
      const audioEl = portraitDom.querySelector('audio');
      expect(audioEl).not.toBeNull();
      if (audioEl) {
        const playSpy = vi.spyOn(audioEl, 'play').mockRejectedValue(new Error('autoplay blocked'));
        const pauseSpy = vi.spyOn(audioEl, 'pause').mockImplementation(() => {});
        const audioPlayBtn = Array.from(portraitDom.querySelectorAll('button')).find(
          (b) => b.textContent === 'Play'
        );
        await act(async () => {
          audioPlayBtn?.click();
        });
        expect(playSpy).toHaveBeenCalled();
        const audioPauseBtn = Array.from(portraitDom.querySelectorAll('button')).find(
          (b) => b.textContent === 'Pause'
        );
        await act(async () => {
          audioPauseBtn?.click();
        });
        expect(pauseSpy).toHaveBeenCalled();

        const portraitWords = portraitDom.querySelectorAll<HTMLButtonElement>('button[data-word-start-ms]');
        await act(async () => {
          portraitWords[1]?.click();
        });
        expect(audioEl.currentTime).toBe(0.5);

        const scrub2 = portraitDom.querySelector(
          'button[aria-label*="Jump to beat 2"]'
        ) as HTMLButtonElement | null;
        await act(async () => {
          scrub2?.click();
        });
        expect(audioEl.currentTime).toBe(4);

        Object.defineProperty(audioEl, 'currentTime', { value: 4.5, writable: true });
        await act(async () => {
          audioEl.dispatchEvent(new Event('timeupdate'));
        });
        expect(portraitDom.textContent).toContain('Closing Vision');

        Object.defineProperty(audioEl, 'currentTime', { value: 0.5, writable: true });
        await act(async () => {
          audioEl.dispatchEvent(new Event('timeupdate'));
        });
        expect(portraitDom.textContent).toContain('Opening Scene');

        await act(async () => {
          audioEl.dispatchEvent(new Event('error'));
        });
        expect(portraitDom.textContent).toContain(
          'Audio could not be loaded. You can still read or step through beats below.'
        );

        await act(async () => {
          audioEl.dispatchEvent(new Event('ended'));
        });
      }
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: origMatchMedia,
      });
    }
  });

  it('preserves Chapter 1 on initial Scroll mount, renders multi-paragraph prose, anchors right-side Map labels inward, and guards dirty Story Editor Back link', async () => {
    let ioCallback: IntersectionObserverCallback | null = null;
    const origIO = globalThis.IntersectionObserver;
    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly scrollMargin = '';
      readonly thresholds = [0.5];
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }
    globalThis.IntersectionObserver = MockIntersectionObserver;

    try {
      const scrollDom = await renderAt('/stories/ada-letters-scroll');
      await waitForCondition(() => (scrollDom.textContent ?? '').includes('Stage Caption One'));

      // Multi-paragraph body renders distinct <p> elements inside Chapter 1
      const firstCard = scrollDom.querySelector<HTMLElement>('[data-beat-index="0"]');
      const secondCard = scrollDom.querySelector<HTMLElement>('[data-beat-index="1"]');
      expect(firstCard?.querySelectorAll('p').length).toBe(2);

      // Simultaneous intersection at scrollY === 0 keeps Chapter 1 active
      await act(async () => {
        ioCallback?.(
          [
            { isIntersecting: true, target: firstCard! } as unknown as IntersectionObserverEntry,
            { isIntersecting: true, target: secondCard! } as unknown as IntersectionObserverEntry,
          ],
          {} as IntersectionObserver
        );
      });
      expect(scrollDom.textContent).toContain('Stage Caption One');

      const fakeCard = document.createElement('div');
      await act(async () => {
        ioCallback?.(
          [
            { isIntersecting: false, target: secondCard! } as unknown as IntersectionObserverEntry,
            { isIntersecting: true, target: fakeCard } as unknown as IntersectionObserverEntry,
            { isIntersecting: true, target: secondCard! } as unknown as IntersectionObserverEntry,
          ],
          {} as IntersectionObserver
        );
      });
      expect(scrollDom.textContent).toContain('Stage Caption Two');

      // Clicking a scroll card activates that chapter
      await act(async () => {
        firstCard?.click();
      });
      expect(scrollDom.textContent).toContain('Stage Caption One');

      const focusSecondBtn = scrollDom.querySelector(
        '[data-beat-index="1"] button'
      ) as HTMLButtonElement | null;
      await act(async () => {
        focusSecondBtn?.click();
      });
      expect(scrollDom.textContent).toContain('Stage Caption Two');

      // Inline Story Draft Editor + Dirty Back-link confirmation modal guard
      const editBtn = Array.from(scrollDom.querySelectorAll('button')).find(
        (b) => b.textContent === 'Preview Edits'
      );
      await act(async () => {
        editBtn?.click();
      });
      const titleInput = scrollDom.querySelector<HTMLInputElement>('input[name="story_title"]');
      expect(titleInput).not.toBeNull();
      const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      act(() => {
        if (titleInput) {
          titleInput.focus();
          inputSetter?.call(titleInput, '  Letters in Iron-Gall Ink  ');
          titleInput.dispatchEvent(new Event('input', { bubbles: true }));
          titleInput.dispatchEvent(new Event('change', { bubbles: true }));
          titleInput.blur();
        }
      });
      expect(titleInput?.value).toBe('Letters in Iron-Gall Ink');

      // Clicking Back link while dirty opens Discard modal; Keep Editing stays in editor
      const backLink = Array.from(scrollDom.querySelectorAll('a')).find((a) =>
        a.textContent?.includes('All Family Stories')
      );
      await act(async () => {
        backLink?.click();
      });
      const discardModal = Array.from(scrollDom.querySelectorAll('dialog')).find((d) => d.open);
      expect(discardModal?.textContent).toContain('Discard unsaved edits?');
      const keepBtn = Array.from(discardModal?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent === 'Keep Editing'
      );
      await act(async () => {
        keepBtn?.click();
      });
      expect(scrollDom.querySelector('input[name="story_title"]')).not.toBeNull();

      // Apply Tab Preview updates heading and displays Tab Preview badge
      const saveDraftBtn = Array.from(scrollDom.querySelectorAll('button')).find(
        (b) => b.textContent === 'Apply Tab Preview'
      );
      await act(async () => {
        saveDraftBtn?.click();
      });
      expect(scrollDom.querySelector('h1')?.textContent).toBe('Letters in Iron-Gall Ink');
      expect(scrollDom.textContent).toContain('Tab Preview');

      // Reopen editor and Discard Preview & Restore Published
      const reopenEditBtn = Array.from(scrollDom.querySelectorAll('button')).find(
        (b) => b.textContent === 'Preview Edits'
      );
      await act(async () => {
        reopenEditBtn?.click();
      });
      const resetBtn = Array.from(scrollDom.querySelectorAll('button')).find(
        (b) => b.textContent === 'Discard Preview & Restore Published'
      );
      await act(async () => {
        resetBtn?.click();
      });
      expect(scrollDom.querySelector('h1')?.textContent).toBe('Letters in Ink');
    } finally {
      globalThis.IntersectionObserver = origIO;
    }

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const mapDom = await renderAt('/stories/ada-england-map');
    await waitForCondition(() => (mapDom.textContent ?? '').includes('Piccadilly, London'));

    // Right-hand map pin (`x > 360`) anchors its SVG label inward (`text-anchor="end"`) so it never clips
    const svgTexts = Array.from(mapDom.querySelectorAll('svg text'));
    expect(svgTexts.some((t) => t.getAttribute('text-anchor') === 'end')).toBe(true);

    // ArrowRight inside an <input> does not hijack map stop navigation
    const tempInput = document.createElement('input');
    mapDom.appendChild(tempInput);
    await act(async () => {
      tempInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(mapDom.textContent).toContain('London Birthplace');
    tempInput.remove();

    const nextStopBtn = Array.from(mapDom.querySelectorAll('button')).find(
      (b) => b.textContent === 'Next Stop'
    );
    await act(async () => {
      nextStopBtn?.click();
    });
    expect(mapDom.textContent).toContain('Ockham Park');

    const prevStopBtn = Array.from(mapDom.querySelectorAll('button')).find(
      (b) => b.textContent === 'Previous Stop'
    );
    await act(async () => {
      prevStopBtn?.click();
    });
    expect(mapDom.textContent).toContain('London Birthplace');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    });
    expect(mapDom.textContent).toContain('Ockham Park');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    });
    expect(mapDom.textContent).toContain('London Birthplace');

    const pins = mapDom.querySelectorAll('circle[role="button"]');
    const secondPin = pins[1];
    await act(async () => {
      secondPin?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(mapDom.textContent).toContain('Ockham Park');

    const firstPin = pins[0];
    await act(async () => {
      firstPin?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    expect(mapDom.textContent).toContain('London Birthplace');

    const yearBtn = Array.from(mapDom.querySelectorAll('button')).find((b) => b.textContent === '1838');
    await act(async () => {
      yearBtn?.click();
    });
    expect(mapDom.textContent).toContain('Ockham Park');

    await act(async () => {
      firstPin?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(mapDom.textContent).toContain('London Birthplace');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const singleMapDom = await renderAt('/stories/single-stop-map', { stories: [SINGLE_STOP_MAP_STORY] });
    await waitForCondition(() => (singleMapDom.textContent ?? '').includes('Piccadilly, London'));
    expect(singleMapDom.querySelector('polyline')).toBeNull();

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const missingDom = await renderAt('/stories/does-not-exist');
    await waitForCondition(() => (missingDom.textContent ?? '').includes('Story unavailable'));

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const failClient: StoriesClient = {
      listStories: async () => [],
      getStory: async () => {
        throw new Error('boom');
      },
    };
    const errStoryDom = await renderAt('/stories/any-slug', { client: failClient });
    await waitForCondition(() => (errStoryDom.textContent ?? '').includes('Unable to load story'));
    expect(errStoryDom.textContent).toContain('boom');
  });

  it('exercises StoryPlayerPage draft editor across scroll and map formats (validation, dirty discard, save, and reset)', async () => {
    const dom = await renderAt('/stories/ada-letters-scroll');
    await waitForCondition(() => (dom.textContent ?? '').includes('Preview Edits'));

    const clickBtn = async (label: string) => {
      const btn = Array.from(dom.querySelectorAll('button')).find((b) =>
        (b.textContent ?? '').includes(label)
      );
      expect(btn).toBeDefined();
      await act(async () => {
        btn?.click();
      });
    };

    const setInputValue = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const proto =
        el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      await act(async () => {
        setter?.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };

    await clickBtn('Preview Edits');
    expect(dom.textContent).toContain('Chapters & Narration');

    const titleInput = dom.querySelector<HTMLInputElement>('input[name="story_title"]');
    const summaryInput = dom.querySelector<HTMLTextAreaElement>('textarea[name="story_summary"]');
    expect(titleInput).not.toBeNull();
    expect(summaryInput).not.toBeNull();

    // Edit title with whitespace and blur to trigger trim
    if (titleInput) {
      await setInputValue(titleInput, '  Revised Notes on the Engine  ');
      await act(async () => {
        titleInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      });
    }
    if (summaryInput) {
      await setInputValue(summaryInput, 'Updated editorial summary for preview.');
    }

    // Edit chapter heading, prose, pull quote, and stage caption
    const beatInputs = Array.from(dom.querySelectorAll<HTMLInputElement>('fieldset input[type="text"]'));
    const beatTextareas = Array.from(dom.querySelectorAll<HTMLTextAreaElement>('fieldset textarea'));
    for (const input of beatInputs) {
      if (input.name !== 'story_title') {
        await setInputValue(input, `${input.value} edited`);
      }
    }
    for (const ta of beatTextareas) {
      if (ta.name !== 'story_summary') {
        await setInputValue(ta, `${ta.value}\n\nAdded paragraph.`);
      }
    }

    // Trigger validation error with empty title
    if (titleInput) {
      await setInputValue(titleInput, '   ');
    }
    await clickBtn('Apply Tab Preview');
    expect(dom.querySelector('[role="alert"]')).not.toBeNull();

    // Cancel while dirty opens discard confirmation; confirm discard closes editor
    await clickBtn('Cancel');
    const discardBtn = Array.from(dom.querySelectorAll('button')).find((b) =>
      /discard/i.test(b.textContent ?? '')
    );
    expect(discardBtn).toBeDefined();
    await act(async () => {
      discardBtn?.click();
    });
    expect(dom.textContent).not.toContain('Apply Tab Preview');

    // Re-open, edit title, save tab preview
    await clickBtn('Preview Edits');
    const titleInput2 = dom.querySelector<HTMLInputElement>('input[name="story_title"]');
    if (titleInput2) {
      await setInputValue(titleInput2, 'Valid Saved Draft Title');
    }
    await clickBtn('Apply Tab Preview');
    expect(dom.textContent).toContain(
      'Preview updated for this browser tab. Closing the tab discards these edits; nothing was published.'
    );
    expect(dom.textContent).toContain('Tab Preview');

    // Reset to published
    await clickBtn('Preview Edits');
    const resetBtn = Array.from(dom.querySelectorAll('button')).find((b) =>
      /restore published/i.test(b.textContent ?? '')
    );
    if (resetBtn) {
      await act(async () => {
        resetBtn.click();
      });
      expect(dom.textContent).toContain('Restored published story.');
    }

    // Also open editor on map story to cover map-specific labels and clean cancel
    act(() => {
      root?.unmount();
    });
    container?.remove();
    const mapDom = await renderAt('/stories/ada-england-map');
    await waitForCondition(() => (mapDom.textContent ?? '').includes('Preview Edits'));
    const editMapBtn = Array.from(mapDom.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Preview Edits')
    );
    await act(async () => {
      editMapBtn?.click();
    });
    expect(mapDom.textContent).toContain('Journey Stops');
    expect(mapDom.textContent).toContain('Stop 1');
    const cancelMapBtn = Array.from(mapDom.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Cancel')
    );
    await act(async () => {
      cancelMapBtn?.click();
    });
    expect(mapDom.textContent).not.toContain('Journey Stops');
  });

  it('mounts StoryPrintBooklet lazily on print triggers and unmounts on afterprint across documentary, scroll, and map stories', async () => {
    const printSpy = vi.fn();
    const origPrint = window.print;
    Object.defineProperty(window, 'print', {
      configurable: true,
      writable: true,
      value: printSpy,
    });

    try {
      // 1. Documentary story: absent on initial screen render, mounts on Print Story, unmounts on afterprint
      const docDom = await renderAt('/stories/ada-engine-film');
      await waitForCondition(() => (docDom.textContent ?? '').includes('Opening Scene'));

      expect(docDom.querySelector('[data-story-print-booklet]')).toBeNull();
      expect(docDom.querySelectorAll('img')).toHaveLength(1);

      const printBtn = Array.from(docDom.querySelectorAll('button')).find(
        (b) => b.textContent === 'Print Story'
      );
      expect(printBtn).toBeDefined();
      await act(async () => {
        printBtn?.click();
      });

      const docBooklet = docDom.querySelector<HTMLElement>('[data-story-print-booklet="documentary"]');
      expect(docBooklet).not.toBeNull();
      expect(docBooklet?.getAttribute('aria-hidden')).toBe('true');
      expect(docBooklet?.querySelectorAll('button')).toHaveLength(0);
      expect(docBooklet?.textContent).toContain('Beat 1\u00A0/\u00A02');
      expect(docBooklet?.textContent).toContain('1843 · London · 4s');
      expect(docBooklet?.textContent).toContain('Opening Scene');
      expect(docBooklet?.textContent).toContain('Ada Lovelace authored the first published algorithm.');
      expect(docBooklet?.textContent).toContain('Caption One: 1843 London');
      expect(docBooklet?.textContent).toContain('Beat 2\u00A0/\u00A02');
      expect(docBooklet?.textContent).toContain('5s');
      expect(docBooklet?.textContent).toContain('Closing Vision');
      expect(docBooklet?.textContent).toContain('She imagined machines weaving algebraic patterns.');
      expect(docBooklet?.textContent).toContain('Caption Two: Symbolic weaving');
      expect(docBooklet?.textContent).toContain('Scientific Memoirs (1843)');
      const docImg = docBooklet?.querySelector('img');
      expect(docImg?.getAttribute('src')).toBe('https://archive.example/note-g.png');
      expect(docImg?.getAttribute('loading')).toBeNull();

      await act(async () => {
        docImg?.dispatchEvent(new Event('load'));
        await Promise.resolve();
      });
      expect(printSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        window.dispatchEvent(new Event('afterprint'));
      });
      expect(docDom.querySelector('[data-story-print-booklet]')).toBeNull();

      act(() => {
        root?.unmount();
      });
      container?.remove();

      // 2. Scroll story print booklet via beforeprint + print-hide on Focus/Viewing buttons + draft toast print-hide
      const scrollDom = await renderAt('/stories/ada-letters-scroll');
      await waitForCondition(() => (scrollDom.textContent ?? '').includes('Letters in Ink'));

      expect(scrollDom.querySelector('[data-story-print-booklet]')).toBeNull();
      expect(scrollDom.querySelectorAll('img')).toHaveLength(1);

      const scrollFocusBtns = scrollDom.querySelectorAll('[data-beat-index] button');
      expect(scrollFocusBtns.length).toBe(2);
      for (const btn of scrollFocusBtns) {
        expect(btn.className).toContain('print-hide');
      }

      act(() => {
        window.dispatchEvent(new Event('beforeprint'));
      });

      const scrollBooklet = scrollDom.querySelector<HTMLElement>('[data-story-print-booklet="scroll"]');
      expect(scrollBooklet).not.toBeNull();
      expect(scrollBooklet?.getAttribute('aria-hidden')).toBe('true');
      expect(scrollBooklet?.textContent).toContain('Chapter 1\u00A0/\u00A02');
      expect(scrollBooklet?.textContent).toContain('Chapter One');
      expect(scrollBooklet?.textContent).toContain('Early correspondence with Charles Babbage.');
      expect(scrollBooklet?.textContent).toContain('A second archival paragraph on the engine.');
      expect(scrollBooklet?.textContent).toContain(
        'That brain of mine is something more than merely mortal.'
      );
      expect(scrollBooklet?.textContent).toContain('Stage Caption One');
      expect(scrollBooklet?.textContent).toContain('Chapter 2\u00A0/\u00A02');
      expect(scrollBooklet?.textContent).toContain('Chapter Two');
      expect(scrollBooklet?.textContent).toContain('Publication of the annotated translation.');
      expect(scrollBooklet?.textContent).toContain('Stage Caption Two');
      expect(scrollBooklet?.textContent).toContain('Bodleian Correspondence');
      const scrollImg = scrollBooklet?.querySelector('img');
      expect(scrollImg?.getAttribute('src')).toBe('https://archive.example/letter.png');
      expect(scrollImg?.getAttribute('loading')).toBeNull();

      await act(async () => {
        window.dispatchEvent(new Event('afterprint'));
      });
      expect(scrollDom.querySelector('[data-story-print-booklet]')).toBeNull();

      // Saving a draft updates booklet and marks toast print-hide
      const editBtn = Array.from(scrollDom.querySelectorAll('button')).find(
        (b) => b.textContent === 'Preview Edits'
      );
      await act(async () => {
        editBtn?.click();
      });
      const saveBtn = Array.from(scrollDom.querySelectorAll('button')).find(
        (b) => b.textContent === 'Apply Tab Preview'
      );
      await act(async () => {
        saveBtn?.click();
      });
      const toastEl = scrollDom.querySelector('[role="status"]');
      expect(toastEl?.className).toContain('print-hide');

      act(() => {
        root?.unmount();
      });
      container?.remove();

      // 3. Map story print booklet with static route SVG + all stops
      const mapDom = await renderAt('/stories/ada-england-map');
      await waitForCondition(() => (mapDom.textContent ?? '').includes('Across England'));

      expect(mapDom.querySelector('[data-story-print-booklet]')).toBeNull();
      expect(mapDom.querySelectorAll('img')).toHaveLength(1);

      act(() => {
        window.dispatchEvent(new Event('beforeprint'));
      });

      const mapBooklet = mapDom.querySelector<HTMLElement>('[data-story-print-booklet="map"]');
      expect(mapBooklet).not.toBeNull();
      expect(mapBooklet?.getAttribute('aria-hidden')).toBe('true');
      const routeSvg = mapBooklet?.querySelector('svg[role="img"]');
      expect(routeSvg).not.toBeNull();
      expect(routeSvg?.querySelector('polyline')).not.toBeNull();
      expect(routeSvg?.querySelectorAll('circle')).toHaveLength(2);
      expect(routeSvg?.querySelectorAll('circle[role="button"]')).toHaveLength(0);
      expect(mapBooklet?.textContent).toContain('Stop 1\u00A0/\u00A02 · 1815');
      expect(mapBooklet?.textContent).toContain('Piccadilly, London (51.509, -0.141)');
      expect(mapBooklet?.textContent).toContain('London Birthplace');
      expect(mapBooklet?.textContent).toContain('Born in Piccadilly, London.');
      expect(mapBooklet?.textContent).toContain('1815 London');
      expect(mapBooklet?.textContent).toContain('Stop 2\u00A0/\u00A02 · 1838');
      expect(mapBooklet?.textContent).toContain('Ockham, Surrey (51.295, -0.464)');
      expect(mapBooklet?.textContent).toContain('Ockham Park');
      expect(mapBooklet?.textContent).toContain('Lived at Ockham Park in Surrey.');
      expect(mapBooklet?.textContent).toContain('1838 Surrey');
      expect(mapBooklet?.textContent).toContain('Estate Registers');
      const mapImg = mapBooklet?.querySelector('img');
      expect(mapImg?.getAttribute('src')).toBe('https://archive.example/piccadilly.png');
      expect(mapImg?.getAttribute('loading')).toBeNull();

      await act(async () => {
        window.dispatchEvent(new Event('afterprint'));
      });
      expect(mapDom.querySelector('[data-story-print-booklet]')).toBeNull();

      act(() => {
        root?.unmount();
      });
      container?.remove();

      // 4. Story without captions (both with and without media) renders cleanly without empty captions
      const noCaptionDoc: DocumentaryStory = {
        ...DOC_STORY,
        id: 'story-doc-nocap',
        slug: 'no-caption-doc',
        beats: [
          { ...DOC_STORY.beats[0]!, caption: '' },
          { ...DOC_STORY.beats[1]!, caption: '' },
        ],
      };
      const noCapDom = await renderAt('/stories/no-caption-doc', { stories: [noCaptionDoc] });
      await waitForCondition(() => (noCapDom.textContent ?? '').includes('Opening Scene'));
      expect(noCapDom.querySelector('[data-story-print-booklet]')).toBeNull();
      act(() => {
        window.dispatchEvent(new Event('beforeprint'));
      });
      const noCapBooklet = noCapDom.querySelector<HTMLElement>('[data-story-print-booklet="documentary"]');
      expect(noCapBooklet?.querySelector('figcaption')).toBeNull();
      expect(noCapBooklet?.querySelector('img')).not.toBeNull();
    } finally {
      Object.defineProperty(window, 'print', {
        configurable: true,
        writable: true,
        value: origPrint,
      });
    }
  });

  it('keeps multi-beat screen loads at 1 img, responds to matchMedia(print), and awaits pending booklet images before window.print()', async () => {
    const printSpy = vi.fn();
    const origPrint = window.print;
    const origMatchMedia = window.matchMedia;
    const origCompleteDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'complete');
    const mediaListeners = new Set<(event: MediaQueryListEvent) => void>();

    Object.defineProperty(window, 'print', {
      configurable: true,
      writable: true,
      value: printSpy,
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: false,
        media: query,
        addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
          mediaListeners.add(listener);
        },
        removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
          mediaListeners.delete(listener);
        },
      })),
    });

    const multiMediaDoc: DocumentaryStory = {
      ...DOC_STORY,
      id: 'story-doc-multi-img',
      slug: 'multi-img-doc',
      beats: [
        {
          ...DOC_STORY.beats[0]!,
          id: 'mb1',
          media: { asset: 'https://archive.example/beat-1.png', alt: 'Beat 1' },
        },
        {
          ...DOC_STORY.beats[1]!,
          id: 'mb2',
          media: { asset: 'https://archive.example/beat-2.png', alt: 'Beat 2' },
        },
        {
          ...DOC_STORY.beats[1]!,
          id: 'mb3',
          title: 'Final Plate',
          media: { asset: 'https://archive.example/beat-3.png', alt: 'Beat 3' },
        },
      ],
    };

    try {
      const dom = await renderAt('/stories/multi-img-doc', { stories: [multiMediaDoc] });
      await waitForCondition(() => (dom.textContent ?? '').includes('Opening Scene'));

      // Initial screen render mounts only the 1 active beat <img> and 0 print booklet nodes
      expect(dom.querySelector('[data-story-print-booklet]')).toBeNull();
      expect(dom.querySelectorAll('img')).toHaveLength(1);

      // matchMedia('print') change mounts and unmounts the booklet
      act(() => {
        for (const listener of mediaListeners) {
          listener({ matches: true } as MediaQueryListEvent);
        }
      });
      const mediaBooklet = dom.querySelector<HTMLElement>('[data-story-print-booklet="documentary"]');
      expect(mediaBooklet).not.toBeNull();
      expect(mediaBooklet?.querySelectorAll('img')).toHaveLength(3);

      act(() => {
        for (const listener of mediaListeners) {
          listener({ matches: false } as MediaQueryListEvent);
        }
      });
      expect(dom.querySelector('[data-story-print-booklet]')).toBeNull();

      // Simulate pending (incomplete) booklet images during Print Story click
      Object.defineProperty(HTMLImageElement.prototype, 'complete', {
        configurable: true,
        get: () => false,
      });

      const printBtn = Array.from(dom.querySelectorAll('button')).find(
        (b) => b.textContent === 'Print Story'
      );
      expect(printBtn).toBeDefined();

      await act(async () => {
        printBtn?.click();
      });

      const booklet = dom.querySelector<HTMLElement>('[data-story-print-booklet="documentary"]');
      expect(booklet).not.toBeNull();
      const imgs = Array.from(booklet?.querySelectorAll('img') ?? []);
      expect(imgs).toHaveLength(3);
      // Must wait for pending images before calling window.print()
      expect(printSpy).not.toHaveBeenCalled();

      // Re-entrant click while awaiting images must not trigger duplicate print calls
      await act(async () => {
        printBtn?.click();
      });
      expect(printSpy).not.toHaveBeenCalled();

      // matchMedia('print') firing matches: false while awaiting images must NOT unmount the booklet
      act(() => {
        for (const listener of mediaListeners) {
          listener({ matches: false } as MediaQueryListEvent);
        }
      });
      expect(dom.querySelector('[data-story-print-booklet="documentary"]')).not.toBeNull();

      // Resolve images via mix of load and error events
      await act(async () => {
        imgs[0]?.dispatchEvent(new Event('load'));
        imgs[1]?.dispatchEvent(new Event('error'));
        await Promise.resolve();
      });
      expect(printSpy).not.toHaveBeenCalled();

      await act(async () => {
        imgs[2]?.dispatchEvent(new Event('load'));
        await Promise.resolve();
      });
      expect(printSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        window.dispatchEvent(new Event('afterprint'));
      });
      expect(dom.querySelector('[data-story-print-booklet]')).toBeNull();

      // Timeout fallback: if images never load, window.print() still runs after 3000 ms
      vi.useFakeTimers();
      try {
        await act(async () => {
          printBtn?.click();
        });
        expect(printSpy).toHaveBeenCalledTimes(1);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(printSpy).toHaveBeenCalledTimes(2);

        // Unmounting while awaiting images aborts the pending print call
        await act(async () => {
          window.dispatchEvent(new Event('afterprint'));
        });
        await act(async () => {
          printBtn?.click();
        });
        act(() => {
          root?.unmount();
        });
        container?.remove();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(printSpy).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }

      // Already-complete images invoke window.print() immediately without waiting
      Object.defineProperty(HTMLImageElement.prototype, 'complete', {
        configurable: true,
        get: () => true,
      });
      const cachedDom = await renderAt('/stories/multi-img-doc', { stories: [multiMediaDoc] });
      await waitForCondition(() => (cachedDom.textContent ?? '').includes('Opening Scene'));
      const cachedPrintBtn = Array.from(cachedDom.querySelectorAll('button')).find(
        (b) => b.textContent === 'Print Story'
      );
      await act(async () => {
        cachedPrintBtn?.click();
      });
      expect(printSpy).toHaveBeenCalledTimes(3);

      // Initial mount under active print media (e.g. emulateMedia({ media: 'print' })) mounts booklet immediately
      act(() => {
        root?.unmount();
      });
      container?.remove();
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn((query: string) => ({
          matches: query === 'print',
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        })),
      });
      const emulatedPrintDom = await renderAt('/stories/multi-img-doc', { stories: [multiMediaDoc] });
      await waitForCondition(() => (emulatedPrintDom.textContent ?? '').includes('Opening Scene'));
      const emulatedBooklet = emulatedPrintDom.querySelector<HTMLElement>(
        '[data-story-print-booklet="documentary"]'
      );
      expect(emulatedBooklet).not.toBeNull();
      expect(emulatedBooklet?.querySelectorAll('img')).toHaveLength(3);
    } finally {
      if (origCompleteDesc) {
        Object.defineProperty(HTMLImageElement.prototype, 'complete', origCompleteDesc);
      } else {
        delete (HTMLImageElement.prototype as { complete?: boolean }).complete;
      }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: origMatchMedia,
      });
      Object.defineProperty(window, 'print', {
        configurable: true,
        writable: true,
        value: origPrint,
      });
    }
  });

  it('covers StoriesContext provider binding, StoriesPersonSlot error/living branches, StoryPlayerPage errors & dirty restore, ScrollStoryPlayer IntersectionObserver, and audio-less DocumentaryPlayer', async () => {
    const { MemoryRouter, Route, Routes } = await import('react-router-dom');
    const { ArchiveProvider } = await import('../context/ArchiveProvider.js');
    const { bindStoriesProvider } = await import('./stories/StoriesContext.js');
    const { StoriesPersonSlot } = await import('./stories/StoriesPersonSlot.js');

    // 1. bindStoriesProvider trims trailing slashes & defaults; useStoriesPlugin throws outside provider
    const mockClient = {
      listStories: vi.fn(async () => {
        throw new Error('slot failure');
      }),
      getStory: vi.fn(async () => null),
    };
    const BoundProvider = bindStoriesProvider({ client: mockClient, basePath: '/tales///' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <BoundProvider>
          <StoriesBasePathProbe />
        </BoundProvider>
      );
    });
    expect(container.querySelector('[data-base]')?.getAttribute('data-base')).toBe('/tales');

    // StoriesPersonSlot returns null on error and on living person
    await act(async () => {
      root?.render(
        <MemoryRouter>
          <BoundProvider>
            <StoriesPersonSlot
              person={{
                id: 'p_dec',
                slug: 'ada',
                full_name: 'Ada Alder',
                given_name: 'Ada',
                surname: 'Alder',
                alt_names: [],
                sex: 'F',
                is_living: false,
                lineage_group: 'ancestors',
                branch: 'primary',
                birth_year: 1850,
                death_year: 1920,
                birth_edtf: '1850',
                death_edtf: '1920',
                portrait_url: null,
                event_count: 0,
                primary_place_id: null,
              }}
            />
          </BoundProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    expect(container.textContent).toBe('');

    const okSlotClient = {
      listStories: vi.fn(async () => [
        {
          id: 'st_1',
          slug: 'scroll-one',
          personId: 'p_dec',
          title: 'River Crossing',
          summary: 'A crossing',
          format: 'scroll' as const,
          beatCount: 1,
          citationCount: 1,
          durationMs: 0,
          publishedAt: '2026-01-01T00:00:00Z',
        },
      ]),
      getStory: vi.fn(async () => null),
    };
    const OkProvider = bindStoriesProvider({ client: okSlotClient });
    await act(async () => {
      root?.render(
        <MemoryRouter>
          <OkProvider>
            <StoriesPersonSlot
              person={{
                id: 'p_dec',
                slug: 'ada',
                full_name: 'Ada Alder',
                given_name: 'Ada',
                surname: 'Alder',
                alt_names: [],
                sex: 'F',
                is_living: false,
                lineage_group: 'ancestors',
                branch: 'primary',
                birth_year: 1850,
                death_year: 1920,
                birth_edtf: '1850',
                death_edtf: '1920',
                portrait_url: null,
                event_count: 0,
                primary_place_id: null,
              }}
            />
          </OkProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Open story →');
    expect(container.textContent).toContain('1\u00A0chapter');

    // 2. StoryPlayerPage loadError + Try again + dirty Discard Preview & Restore Published confirmation
    let playerCalls = 0;
    const flakyClient = {
      listStories: vi.fn(async () => []),
      getStory: vi.fn(async () => {
        playerCalls += 1;
        if (playerCalls === 1) {
          throw new Error('Story fetch failed');
        }
        return { ...DOC_STORY, audio: undefined };
      }),
    };
    const { StoryPlayerPage } = await import('./stories/StoryPlayerPage.js');
    const { KinloomPluginProvider } = await import('./PluginContext.js');
    const FlakyProvider = bindStoriesProvider({ client: flakyClient });
    await act(async () => {
      root?.render(
        <MemoryRouter key="flaky-player" initialEntries={['/stories/fast-auto-doc']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
            <KinloomPluginProvider plugins={[]}>
              <FlakyProvider>
                <Routes>
                  <Route path="/stories/:slug" element={<StoryPlayerPage />} />
                </Routes>
              </FlakyProvider>
            </KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    await waitForCondition(() => (container?.textContent ?? '').includes('Story fetch failed'));
    const retryBtn = [...(container?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (b) => b.textContent === 'Try again'
    );
    await act(async () => {
      retryBtn?.click();
      await Promise.resolve();
    });
    await waitForCondition(() => (container?.textContent ?? '').includes('Story Transcript'));

    // Open Preview Edits, apply draft, reopen, edit dirty, click Discard Preview & Restore Published -> modal confirm
    const previewBtn = [...(container?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (b) => b.textContent === 'Preview Edits'
    );
    await act(async () => {
      previewBtn?.click();
    });
    const titleInput = container.querySelector<HTMLInputElement>('input[type="text"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(titleInput, 'Draft Title Tab');
      titleInput?.dispatchEvent(new Event('input', { bubbles: true }));
      titleInput?.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const applyBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Apply Tab Preview'
    );
    await act(async () => {
      applyBtn?.click();
    });
    expect(container.textContent).toContain('Tab Preview');
    const reopenBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Preview Edits'
    );
    await act(async () => {
      reopenBtn?.click();
    });
    const titleInput2 = container.querySelector<HTMLInputElement>('input[type="text"]');
    await act(async () => {
      setter?.call(titleInput2, 'Unsaved Dirty Title');
      titleInput2?.dispatchEvent(new Event('input', { bubbles: true }));
      titleInput2?.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const restoreBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Discard Preview & Restore Published'
    );
    await act(async () => {
      restoreBtn?.click();
    });
    expect(container.textContent).toContain('Discard preview and restore published?');
    const confirmBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Restore Published'
    );
    await act(async () => {
      confirmBtn?.click();
    });
    expect(container.textContent).toContain('Restored published story.');

    // 3. ScrollStoryPlayer with mocked IntersectionObserver & deep-link ?beat=2
    const origIo = globalThis.IntersectionObserver;
    let ioCallback: IntersectionObserverCallback | null = null;
    class MockIo implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly scrollMargin = '';
      readonly thresholds = [0.5];
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb;
      }
      disconnect(): void {}
      observe(): void {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
      unobserve(): void {}
    }
    globalThis.IntersectionObserver = MockIo;
    try {
      const scrollDom = await renderAt('/stories/ada-letters-scroll?beat=2');
      await waitForCondition(() => (scrollDom.textContent ?? '').includes('Chapter 1'));
      const articles = [...scrollDom.querySelectorAll('article[data-beat-index]')];
      await act(async () => {
        ioCallback?.(
          [{ isIntersecting: true, target: articles[0]! } as unknown as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
        Object.defineProperty(window, 'scrollY', { configurable: true, value: 120 });
        window.dispatchEvent(new Event('scroll'));
        ioCallback?.(
          [{ isIntersecting: true, target: articles[1]! } as unknown as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    } finally {
      globalThis.IntersectionObserver = origIo;
    }
  });

  it('avoids wasted renders on living StoriesPersonSlot mounts/transitions and ignores cancelled requests', async () => {
    const { Profiler } = await import('react');
    const { MemoryRouter } = await import('react-router-dom');
    const { bindStoriesProvider } = await import('./stories/StoriesContext.js');
    const { StoriesPersonSlot } = await import('./stories/StoriesPersonSlot.js');

    const livingByFlag: Person = {
      id: 'p_liv',
      slug: 'liv',
      full_name: 'Sam Living',
      given_name: 'Sam',
      surname: 'Living',
      alt_names: [],
      sex: 'U',
      is_living: true,
      lineage_group: 'living',
      branch: 'primary',
      birth_year: 1990,
      death_year: null,
      birth_edtf: '1990',
      death_edtf: '',
      portrait_url: null,
      event_count: 0,
      primary_place_id: null,
    };
    const livingByName: Person = { ...livingByFlag, id: 'p_liv_name', full_name: 'Living', is_living: false };
    const deceasedA: Person = {
      ...livingByFlag,
      id: 'p_dec_a',
      full_name: 'Ada Alder',
      is_living: false,
      death_year: 1920,
      death_edtf: '1920',
    };
    const deceasedB: Person = { ...deceasedA, id: 'p_dec_b', full_name: 'Grace Alder' };

    const sampleStory = {
      id: 'st_slot',
      slug: 'river-crossing',
      personId: 'p_dec_a',
      title: 'River Crossing',
      summary: 'Crossing',
      format: 'scroll' as const,
      beatCount: 1,
      citationCount: 1,
      durationMs: 0,
      publishedAt: '2026-01-01T00:00:00Z',
    };

    type Deferred = {
      promise: Promise<(typeof sampleStory)[]>;
      resolve: (v: (typeof sampleStory)[]) => void;
      reject: (e: unknown) => void;
    };
    const makeDeferred = (): Deferred => {
      let resolve!: (v: (typeof sampleStory)[]) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<(typeof sampleStory)[]>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    const calls: Deferred[] = [];
    const listStories = vi.fn(() => {
      const d = makeDeferred();
      calls.push(d);
      return d.promise;
    });
    const BoundProvider = bindStoriesProvider({
      client: { listStories, getStory: vi.fn(async () => null) },
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    let commits = 0;
    const onRender = () => {
      commits += 1;
    };

    const renderPerson = async (person: Person) => {
      await act(async () => {
        root?.render(
          <MemoryRouter>
            <BoundProvider>
              <Profiler id="stories-person-slot" onRender={onRender}>
                <StoriesPersonSlot person={person} />
              </Profiler>
            </BoundProvider>
          </MemoryRouter>
        );
      });
    };

    // 1. Living by flag: exactly 1 commit and 0 fetches
    commits = 0;
    await renderPerson(livingByFlag);
    expect(commits).toBe(1);
    expect(listStories).not.toHaveBeenCalled();
    expect(container.textContent).toBe('');

    // 2. Living by name: 0 fetches
    await renderPerson(livingByName);
    expect(listStories).not.toHaveBeenCalled();

    // 3. Deceased A loads a story, then transitions to living with exactly 1 commit
    await renderPerson(deceasedA);
    await act(async () => {
      calls[0]?.resolve([sampleStory]);
      await Promise.resolve();
    });
    expect(container.textContent).toContain('River Crossing');

    commits = 0;
    await renderPerson(livingByFlag);
    expect(commits).toBe(1);
    expect(container.textContent).toBe('');

    // 4. Deceased A -> deceased B hides A's stories immediately and ignores cancelled resolve
    await renderPerson(deceasedA);
    const idxA = calls.length - 1;
    await renderPerson(deceasedB);
    expect(container.textContent).toBe('');
    await act(async () => {
      calls[idxA]?.resolve([sampleStory]);
      await Promise.resolve();
    });
    expect(container.textContent).toBe('');

    // 5. Reject after having loaded stories clears them, then unmount while pending ignores cancelled reject
    await act(async () => {
      calls[calls.length - 1]?.reject(new Error('load failed'));
      await Promise.resolve();
    });
    expect(container.textContent).toBe('');

    await renderPerson(deceasedA);
    const abortIdx = calls.length - 1;
    act(() => {
      root?.unmount();
    });
    root = null;
    await act(async () => {
      calls[abortIdx]?.reject(new Error('aborted'));
      await Promise.resolve();
    });
  });
});
