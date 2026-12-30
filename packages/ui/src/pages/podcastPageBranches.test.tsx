/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  type ArchiveDataSource,
  type KinloomSiteConfig,
  type Narrative,
  parseKinloomConfig,
} from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveUiProvider } from '../context/ArchiveUiContext.js';
import { ArchiveDataContext, type ArchiveDataContextValue } from '../context/archiveDataContextCore.js';
import {
  type ActiveNarrativeAudioTrack,
  NarrativeAudioContext,
  type NarrativeAudioContextValue,
} from '../context/NarrativeAudioContext.js';
import { PodcastPage } from './PodcastPage.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Garcia Family Archive',
    familyName: 'Garcia',
    gedcomSourceName: 'GARCIA_ARCHIVE',
    subtitle: 'Narrated family stories',
  },
  privacy: {
    livingCutoffYears: 110,
    referenceYear: 2026,
  },
});

const DECEASED_ALEX = {
  id: 'per_alex',
  slug: 'alex-garcia',
  full_name: 'Alex Garcia',
  given_name: 'Alex',
  surname: 'Garcia',
  alt_names: [],
  sex: 'U' as const,
  birth_edtf: '1880',
  death_edtf: '1955',
  birth_year: 1880,
  death_year: 1955,
  portrait_url: null,
  event_count: 0,
  is_living: false,
  lineage_group: 'ancestor' as const,
  primary_place_id: null,
};

function makeNarrative(
  overrides: Partial<Narrative> & { id: string; slug: string; title: string }
): Narrative {
  return {
    kind: 'biography',
    subject_person_id: DECEASED_ALEX.id,
    person_ids: [DECEASED_ALEX.id],
    place_ids: [],
    event_ids: [],
    source_ids: [],
    body_md: 'Synthetic archival narration body.',
    updated_at: '2026-03-10T10:00:00Z',
    extensions: {
      narrative_audio: {
        file: `/media/audio/${overrides.slug}.mp3`,
        duration_seconds: 120,
      },
    },
    ...overrides,
  };
}

function makeBundle(narratives: Narrative[]): ArchiveBundle {
  return {
    meta: {
      generated_at: '2026-04-01T00:00:00Z',
      build_mode: 'public',
      counts: {
        people: 1,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
        media: 0,
        narratives: narratives.length,
      },
    },
    people: [DECEASED_ALEX],
    places: [],
    sources: [],
    events: [],
    media: [],
    residence_spans: [],
    place_ancestors: {},
    kinship: [],
    narratives,
  };
}

function makeArchiveContext(overrides: Partial<ArchiveDataContextValue> = {}): ArchiveDataContextValue {
  const bundle = overrides.bundle === undefined ? null : overrides.bundle;
  const noopDataSource: ArchiveDataSource = {
    loadArchive: async () => {
      throw new Error('not used');
    },
    loadReadings: async () => ({ version: 1, documents: {}, event_page_map: {} }),
  };
  return {
    siteConfig,
    baseUrl: '/',
    dataSource: noopDataSource,
    adminDataSource: null,
    bundle,
    etag: null,
    loading: false,
    error: null,
    status: 'ready',
    peopleById: new Map(bundle ? bundle.people.map((p) => [p.id, p]) : []),
    peopleBySlug: new Map(bundle ? bundle.people.map((p) => [p.slug, p]) : []),
    placesById: new Map(),
    placesBySlug: new Map(),
    sourcesById: new Map(),
    eventsById: new Map(),
    readings: null,
    readingsLoading: false,
    readingsError: null,
    readableSourceIds: new Set(),
    featuredDocumentId: null,
    ensureReadings: vi.fn(),
    loadMediaChecklist: async () => [],
    reloadArchive: vi.fn(),
    refreshSession: async () => {},
    signOut: vi.fn(),
    signingOut: false,
    session: { authenticated: false, principal_kind: 'anonymous' },
    capabilities: {
      canEdit: false,
      canUploadMedia: false,
      hasRevisionHistory: false,
      hasTalk: false,
      canManageSite: false,
    },
    authProviders: { google: false, magicLink: false },
    pronunciations: {},
    setPronunciations: vi.fn(),
    ...overrides,
  };
}

function makeAudioContext(overrides: Partial<NarrativeAudioContextValue> = {}): NarrativeAudioContextValue {
  return {
    activeTrack: null,
    isPlaying: false,
    playbackError: null,
    duration: 0,
    playbackRate: 1,
    getCurrentTime: () => 0,
    toggleTrack: vi.fn(),
    togglePlayPause: vi.fn(),
    seek: vi.fn(),
    seekTrack: vi.fn(),
    skip: vi.fn(),
    cycleSpeed: vi.fn(),
    dismiss: vi.fn(),
    ...overrides,
  };
}

const cleanups: Array<() => void> = [];

function renderPodcastPage(
  archiveCtx: ArchiveDataContextValue,
  audioCtx: NarrativeAudioContextValue | null
): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const content: React.ReactElement = (
    <MemoryRouter initialEntries={['/podcast']}>
      <ArchiveDataContext.Provider value={archiveCtx}>
        <ArchiveUiProvider>
          <NarrativeAudioContext.Provider value={audioCtx}>
            <PodcastPage />
          </NarrativeAudioContext.Provider>
        </ArchiveUiProvider>
      </ArchiveDataContext.Provider>
    </MemoryRouter>
  );
  act(() => {
    root.render(content);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return container;
}

async function waitForSelector(selector: string, timeoutMs = 3000): Promise<Element> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const el = document.querySelector(selector);
    if (el) {
      return el;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('PodcastPage uncovered branches', () => {
  it('renders loading state, error retry action, and empty episode notice', () => {
    const loadingContainer = renderPodcastPage(makeArchiveContext({ loading: true, bundle: null }), null);
    expect(loadingContainer.textContent).toContain('Loading family podcast episodes…');

    const reloadArchive = vi.fn();
    const errorContainer = renderPodcastPage(
      makeArchiveContext({ error: 'Network down', bundle: null, reloadArchive }),
      null
    );
    expect(errorContainer.textContent).toContain('Try again');
    const retryBtn = [...errorContainer.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Try again'
    );
    act(() => {
      retryBtn?.click();
    });
    expect(reloadArchive).toHaveBeenCalledTimes(1);

    const emptyContainer = renderPodcastPage(makeArchiveContext({ bundle: makeBundle([]) }), null);
    expect(emptyContainer.textContent).not.toContain('0 episodes available.');
    expect(emptyContainer.textContent).toContain('No narrated narrative episodes are available yet.');
  });

  it('filters across multiple episode kinds and hides filters when only one kind exists', () => {
    const singleBundle = makeBundle([
      makeNarrative({ id: 'n_single', slug: 'single-bio', title: 'Single Bio', kind: 'biography' }),
    ]);
    const singleContainer = renderPodcastPage(makeArchiveContext({ bundle: singleBundle }), null);
    expect(singleContainer.textContent).toContain(
      '1 narrated narrative episode listed here (subscribe via RSS for all episodes, including documentaries).'
    );
    expect(singleContainer.querySelector('[aria-label="Filter podcast episodes"]')).toBeNull();

    const multiBundle = makeBundle([
      makeNarrative({ id: 'n_bio', slug: 'bio-ep', title: 'Bio Episode', kind: 'biography' }),
      makeNarrative({ id: 'n_story', slug: 'story-ep', title: 'Story Episode', kind: 'family_story' }),
      makeNarrative({ id: 'n_memoir', slug: 'memoir-ep', title: 'Memoir Episode', kind: 'memoir' }),
    ]);
    const multiContainer = renderPodcastPage(makeArchiveContext({ bundle: multiBundle }), null);
    expect(multiContainer.textContent).toContain(
      '3 narrated narrative episodes listed here (subscribe via RSS for all episodes, including documentaries).'
    );

    const filterButtons = [
      ...multiContainer.querySelectorAll<HTMLButtonElement>('[aria-label="Filter podcast episodes"] button'),
    ];
    expect(filterButtons.map((b) => b.textContent?.trim())).toEqual([
      'All (3)',
      'Biographies',
      'Memoirs',
      'Family Stories',
    ]);

    const memoirsBtn = filterButtons.find((b) => b.textContent?.trim() === 'Memoirs');
    act(() => {
      memoirsBtn?.click();
    });
    expect(memoirsBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(multiContainer.querySelectorAll('li[data-testid^="podcast-episode-"]')).toHaveLength(1);
    expect(multiContainer.textContent).toContain('Memoir Episode');

    const storiesBtn = filterButtons.find((b) => b.textContent?.trim() === 'Family Stories');
    act(() => {
      storiesBtn?.click();
    });
    expect(multiContainer.textContent).toContain('Story Episode');

    const allBtn = filterButtons.find((b) => b.textContent?.trim() === 'All (3)');
    act(() => {
      allBtn?.click();
    });
    expect(multiContainer.querySelectorAll('li[data-testid^="podcast-episode-"]')).toHaveLength(3);
  });

  it('toggles inline HTML audio fallback when NarrativeAudioContext is unavailable', () => {
    const bundle = makeBundle([
      makeNarrative({ id: 'n_fb', slug: 'fallback-ep', title: 'Fallback Episode', kind: 'biography' }),
    ]);
    const container = renderPodcastPage(makeArchiveContext({ bundle }), null);
    const playBtn = container.querySelector<HTMLButtonElement>('[data-testid="podcast-play-fallback-ep"]');
    expect(container.querySelector('audio.podcast-inline-audio')).toBeNull();

    act(() => {
      playBtn?.click();
    });
    const inlineAudio = container.querySelector<HTMLAudioElement>('audio.podcast-inline-audio');
    expect(inlineAudio).not.toBeNull();
    expect(inlineAudio?.getAttribute('src')).toContain('/media/audio/fallback-ep.mp3');

    act(() => {
      playBtn?.click();
    });
    expect(container.querySelector('audio.podcast-inline-audio')).toBeNull();
  });

  it('builds rich audio tracks including legacy editor_notes_start_seconds, artwork, and playing/paused labels', () => {
    const bundle = makeBundle([
      makeNarrative({
        id: 'n_active',
        slug: 'active-ep',
        title: 'Active Episode',
        kind: 'biography',
        extensions: {
          audio: {
            file: '/media/audio/active-ep.mp3',
            duration_seconds: 210,
            editor_notes_start_seconds: 150,
            artwork: '/media/img/cover.jpg',
          },
        },
      }),
      makeNarrative({
        id: 'n_paused',
        slug: 'paused-ep',
        title: 'Paused Episode',
        kind: 'family_story',
        extensions: {
          narrative_audio: {
            file: '/media/audio/paused-ep.mp3',
            duration_seconds: 90,
            editor_notes_start_seconds: -5,
          },
        },
      }),
    ]);

    const activeTrack: ActiveNarrativeAudioTrack = {
      narrativeId: 'n_active',
      narrativeSlug: 'active-ep',
      narrativeTitle: 'Active Episode',
      narrativeKind: 'biography',
      customLabel: null,
      personName: 'Alex Garcia',
      personSlug: 'alex-garcia',
      personInitials: 'AG',
      src: '/media/audio/active-ep.mp3',
      duration: 210,
      editorNotesStart: 150,
      storyVoice: 'Charon',
      notesVoice: 'Kore',
      artworkUrl: null,
      isLivingSubject: false,
    };

    const toggleTrack = vi.fn();
    const audioCtx = makeAudioContext({
      activeTrack,
      isPlaying: true,
      getCurrentTime: () => 42,
      toggleTrack,
    });

    const container = renderPodcastPage(makeArchiveContext({ bundle }), audioCtx);

    const activePlayBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="podcast-play-active-ep"]'
    );
    const pausedPlayBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="podcast-play-paused-ep"]'
    );
    expect(activePlayBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(activePlayBtn?.textContent).toContain('Pause');
    expect(pausedPlayBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(pausedPlayBtn?.textContent).toContain('Play');

    act(() => {
      activePlayBtn?.click();
      pausedPlayBtn?.click();
    });

    expect(toggleTrack).toHaveBeenCalledTimes(2);
    expect(toggleTrack.mock.calls[0]?.[0]).toMatchObject({
      narrativeId: 'n_active',
      narrativeKind: 'biography',
      editorNotesStart: 150,
      personSlug: 'alex-garcia',
    });
    expect(toggleTrack.mock.calls[1]?.[0]).toMatchObject({
      narrativeId: 'n_paused',
      narrativeKind: 'family_story',
      editorNotesStart: null,
    });
  });

  it('preserves 1-tap native share on coarse-pointer mobile and opens ShareInviteModal with timestamp toggle on desktop', async () => {
    const shareMock = vi.fn().mockResolvedValue(undefined);
    const origShare = navigator.share;
    const origCanShare = navigator.canShare;
    const origClipboard = navigator.clipboard;
    const origMatchMedia = window.matchMedia;

    try {
      Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: (query: string) => ({
          matches: query === '(pointer: coarse)',
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        }),
      });

      const bundle = makeBundle([
        makeNarrative({ id: 'n_sh', slug: 'share-ep', title: 'Share Episode', kind: 'biography' }),
      ]);
      const audioCtx = makeAudioContext({
        activeTrack: {
          narrativeId: 'n_sh',
          narrativeSlug: 'share-ep',
          narrativeTitle: 'Share Episode',
          narrativeKind: 'biography',
          customLabel: null,
          personName: 'Alex Garcia',
          personSlug: 'alex-garcia',
          personInitials: 'AG',
          src: '/media/audio/share-ep.mp3',
          duration: 120,
          editorNotesStart: null,
          storyVoice: 'Charon',
          notesVoice: 'Kore',
          artworkUrl: null,
          isLivingSubject: false,
        },
        isPlaying: false,
        getCurrentTime: () => 67.8,
      });

      const container = renderPodcastPage(makeArchiveContext({ bundle }), audioCtx);

      expect(container.querySelector('[data-testid="podcast-page-share-btn"]')).toBeNull();

      // 1-tap native share on coarse-pointer mobile for Episode includes current playback timestamp (?t=67)
      const shareEpBtn = container.querySelector<HTMLButtonElement>('[data-testid="podcast-share-share-ep"]');
      await act(async () => {
        shareEpBtn?.click();
        await Promise.resolve();
      });
      expect(shareMock).toHaveBeenCalledTimes(1);
      expect(String((shareMock.mock.calls[0]?.[0] as { url?: string })?.url ?? '')).toContain('t=67');

      // Desktop (fine pointer) opens ShareInviteModal with timestamp toggle & clipboard copy
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: (query: string) => ({
          matches: false,
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        }),
      });
      Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

      await act(async () => {
        shareEpBtn?.click();
        await Promise.resolve();
      });
      const modal = document.querySelector<HTMLElement>('[data-testid="share-invite-modal"]');
      expect(modal).not.toBeNull();
      const tsToggle = modal?.querySelector<HTMLInputElement>('[data-testid="share-audio-timestamp-toggle"]');
      expect(tsToggle?.checked).toBe(true);
      expect(modal?.textContent).toContain('Start at current time (1:07)');

      // Unchecking timestamp toggle removes ?t=67 from copied URL
      await act(async () => {
        tsToggle?.click();
      });
      expect(tsToggle?.checked).toBe(false);

      const copyBtn = modal?.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]');
      await act(async () => {
        copyBtn?.click();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      const copiedWithoutTs = String(writeText.mock.calls[0]?.[0] ?? '');
      expect(copiedWithoutTs).toContain('audio=share-ep');
      expect(copiedWithoutTs).not.toContain('t=67');
    } finally {
      Object.defineProperty(navigator, 'share', { configurable: true, value: origShare });
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: origCanShare });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClipboard });
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: origMatchMedia });
    }
  });

  it('opens and closes SubscribePodcastModal', async () => {
    const container = renderPodcastPage(makeArchiveContext({ bundle: makeBundle([]) }), null);
    const subscribeBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="podcast-page-subscribe-btn"]'
    );
    await act(async () => {
      subscribeBtn?.click();
    });
    await waitForSelector('[data-testid="subscribe-podcast-modal"]');
    const closeBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Close podcast subscription dialog"].podcast-close-btn, [data-testid="subscribe-podcast-modal"] button[aria-label="Close podcast subscription dialog"]'
    );
    expect(closeBtn).not.toBeNull();
    act(() => {
      closeBtn?.click();
    });
    expect(document.querySelector('[data-testid="subscribe-podcast-modal"]')).toBeNull();
  });
});
