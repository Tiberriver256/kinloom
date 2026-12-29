/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  type ArchiveDataSource,
  compileArchive,
  type KinloomSiteConfig,
  type Narrative,
  parseKinloomConfig,
} from '@kinloom/core';
import type React from 'react';
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveUiProvider } from '../../context/ArchiveUiContext.js';
import { ArchiveDataContext, type ArchiveDataContextValue } from '../../context/archiveDataContextCore.js';
import { KinloomApp } from '../../KinloomApp.js';
import * as cxModule from '../../lib/cx.js';
import { PodcastPage } from '../../pages/PodcastPage.js';
import { createNarrativeAudioPlugin } from '../narrativeAudioPlugin.js';
import { type ActiveNarrativeAudioTrack, NarrativeAudioProvider, useNarrativeAudio } from './audioContext.js';
import { NarrativeAudioDock } from './NarrativeAudioDock.js';
import { NarrativeAudioMarginBar } from './NarrativeAudioMarginBar.js';
import * as narrativeAudioShare from './narrativeAudioShare.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Garcia Family Archive',
    familyName: 'Garcia',
    gedcomSourceName: 'GARCIA_RENDER_TEST',
    subtitle: 'Synthetic family archive',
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
        duration_seconds: 180,
        editor_notes_start_seconds: 90,
      },
    },
    ...overrides,
  };
}

function makeArchiveContext(bundle: ArchiveBundle): ArchiveDataContextValue {
  const noopDataSource: ArchiveDataSource = {
    loadArchive: async () => ({ bundle, etag: null, notModified: false }),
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
    peopleById: new Map(bundle.people.map((p) => [p.id, p])),
    peopleBySlug: new Map(bundle.people.map((p) => [p.slug, p])),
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
  };
}

function makeTrack(overrides: Partial<ActiveNarrativeAudioTrack> = {}): ActiveNarrativeAudioTrack {
  return {
    narrativeId: 'nar_a',
    narrativeSlug: 'track-a',
    narrativeTitle: 'Track A Story',
    narrativeKind: 'family_story',
    personName: 'Alex Garcia',
    personSlug: 'alex-garcia',
    personInitials: 'AG',
    src: '/media/audio/track-a.mp3',
    duration: 120,
    editorNotesStart: 90,
    storyVoice: 'Charon',
    notesVoice: 'Kore',
    isLivingSubject: false,
    ...overrides,
  };
}

function dispatchTimeUpdate(audioEl: HTMLAudioElement, seconds: number): void {
  Object.defineProperty(audioEl, 'currentTime', {
    configurable: true,
    writable: true,
    value: seconds,
  });
  act(() => {
    audioEl.dispatchEvent(new Event('timeupdate'));
  });
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
}

const cleanups: Array<() => void> = [];

function mount(element: React.ReactElement): { container: HTMLDivElement; root: Root } {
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
  return { container, root };
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

const StartPlaybackButton: React.FC<{ readonly track: ActiveNarrativeAudioTrack }> = ({ track }) => {
  const audio = useNarrativeAudio();
  return (
    <button
      type="button"
      data-testid="start-track-a"
      onClick={() => {
        audio?.toggleTrack(track);
      }}
    >
      Start
    </button>
  );
};

describe('narrativeAudio render isolation', () => {
  it('triggers zero PodcastPage and PodcastEpisodeCard re-renders on timeupdate ticks while capturing exact share timestamps', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    try {
      const { bundle } = compileArchive({
        siteConfig,
        mode: 'public',
        people: [DECEASED_ALEX],
        places: [],
        events: [],
        sources: [],
        kinship: [],
        narratives: [
          makeNarrative({ id: 'n_ep1', slug: 'ep-one', title: 'Episode One' }),
          makeNarrative({ id: 'n_ep2', slug: 'ep-two', title: 'Episode Two', kind: 'family_story' }),
          makeNarrative({ id: 'n_ep3', slug: 'ep-three', title: 'Episode Three', kind: 'memoir' }),
        ],
      });

      let pageRenders = 0;
      const { container } = mount(
        <MemoryRouter initialEntries={['/podcast']}>
          <ArchiveDataContext.Provider value={makeArchiveContext(bundle)}>
            <ArchiveUiProvider>
              <NarrativeAudioProvider>
                <Profiler
                  id="podcast-page"
                  onRender={() => {
                    pageRenders += 1;
                  }}
                >
                  <PodcastPage />
                </Profiler>
              </NarrativeAudioProvider>
            </ArchiveUiProvider>
          </ArchiveDataContext.Provider>
        </MemoryRouter>
      );

      const audioEl = container.querySelector<HTMLAudioElement>('audio');
      expect(audioEl).not.toBeNull();
      if (audioEl) {
        vi.spyOn(audioEl, 'play').mockResolvedValue(undefined);
        vi.spyOn(audioEl, 'pause').mockImplementation(() => {});
      }

      const playEp1 = container.querySelector<HTMLButtonElement>('[data-testid="podcast-play-ep-one"]');
      expect(playEp1).not.toBeNull();
      act(() => {
        playEp1?.click();
      });

      const cxSpy = vi.spyOn(cxModule, 'cx');
      pageRenders = 0;

      if (audioEl) {
        dispatchTimeUpdate(audioEl, 12);
        dispatchTimeUpdate(audioEl, 28);
        dispatchTimeUpdate(audioEl, 53);
        dispatchTimeUpdate(audioEl, 67.6);
      }

      const episodeCardRendersOnTick = cxSpy.mock.calls.filter(
        (call) => call[1] === 'podcast-episode-card'
      ).length;
      expect(pageRenders).toBe(0);
      expect(episodeCardRendersOnTick).toBe(0);

      // Clicking Share on the active episode opens ShareInviteModal with the exact ref-backed playback timestamp (?t=67)
      cxSpy.mockClear();
      const shareEp1 = container.querySelector<HTMLButtonElement>('[data-testid="podcast-share-ep-one"]');
      await act(async () => {
        shareEp1?.click();
        await Promise.resolve();
      });

      // Opening the hoisted ShareInviteModal leaves all memoized episode cards untouched
      const episodeCardRendersOnShare = cxSpy.mock.calls.filter(
        (call) => call[1] === 'podcast-episode-card'
      ).length;
      expect(episodeCardRendersOnShare).toBe(0);

      const modal = document.querySelector<HTMLElement>('[data-testid="share-invite-modal"]');
      expect(modal).not.toBeNull();
      expect(modal?.textContent).toContain('Start at current time (1:07)');
      const copyBtn = modal?.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]');
      await act(async () => {
        copyBtn?.click();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      const copiedUrl = String(writeText.mock.calls[0]?.[0] ?? '');
      expect(copiedUrl).toContain('audio=ep-one');
      expect(copiedUrl).toContain('t=67');
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  it('triggers zero re-renders on inactive NarrativeAudioMarginBar instances while updating the active bar and share timestamp', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    try {
      const trackA = makeTrack({ narrativeId: 'nar_a', narrativeSlug: 'track-a', narrativeTitle: 'Track A' });
      const trackB = makeTrack({
        narrativeId: 'nar_b',
        narrativeSlug: 'track-b',
        narrativeTitle: 'Track B',
        src: '/media/audio/track-b.mp3',
      });
      const trackC = makeTrack({
        narrativeId: 'nar_c',
        narrativeSlug: 'track-c',
        narrativeTitle: 'Track C',
        src: '/media/audio/track-c.mp3',
      });

      const counts = { a: 0, b: 0, c: 0 };
      const { container } = mount(
        <MemoryRouter initialEntries={['/person/alex-garcia']}>
          <NarrativeAudioProvider>
            <Profiler
              id="bar-a"
              onRender={() => {
                counts.a += 1;
              }}
            >
              <NarrativeAudioMarginBar track={trackA} />
            </Profiler>
            <Profiler
              id="bar-b"
              onRender={() => {
                counts.b += 1;
              }}
            >
              <NarrativeAudioMarginBar track={trackB} />
            </Profiler>
            <Profiler
              id="bar-c"
              onRender={() => {
                counts.c += 1;
              }}
            >
              <NarrativeAudioMarginBar track={trackC} />
            </Profiler>
          </NarrativeAudioProvider>
        </MemoryRouter>
      );

      const audioEl = container.querySelector<HTMLAudioElement>('audio');
      expect(audioEl).not.toBeNull();
      if (audioEl) {
        vi.spyOn(audioEl, 'play').mockResolvedValue(undefined);
        vi.spyOn(audioEl, 'pause').mockImplementation(() => {});
      }

      const bars = container.querySelectorAll<HTMLElement>('[data-testid="narrative-audio-margin-bar"]');
      expect(bars).toHaveLength(3);

      const playTrackA = bars[0]?.querySelector<HTMLButtonElement>('.narrative-audio-play-btn');
      act(() => {
        playTrackA?.click();
      });

      counts.a = 0;
      counts.b = 0;
      counts.c = 0;

      if (audioEl) {
        dispatchTimeUpdate(audioEl, 15);
        dispatchTimeUpdate(audioEl, 42);
        dispatchTimeUpdate(audioEl, 95);
      }

      // Inactive margin bars stay completely idle across playback ticks
      expect(counts.b).toBe(0);
      expect(counts.c).toBe(0);
      expect(counts.a).toBeGreaterThanOrEqual(3);

      // Active margin bar updates time readout, scrub bar, and Editor's Notes mode
      const activeBar = container.querySelectorAll<HTMLElement>(
        '[data-testid="narrative-audio-margin-bar"]'
      )[0];
      expect(activeBar?.textContent).toContain('1:35');
      expect(activeBar?.textContent).toContain("Editor's Notes");
      const activeSlider = activeBar?.querySelector<HTMLInputElement>('input[type="range"]');
      expect(activeSlider?.value).toBe('95');

      // Clicking Share on the active margin bar captures the exact timestamp (?t=95)
      const shareBtn = activeBar?.querySelector<HTMLButtonElement>(
        '[data-testid="narrative-audio-share-btn"]'
      );
      await act(async () => {
        shareBtn?.click();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      const copiedUrl = String(writeText.mock.calls[0]?.[0] ?? '');
      expect(copiedUrl).toContain('audio=track-a');
      expect(copiedUrl).toContain('t=95');
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  it('keeps NarrativeAudioDock non-time controls stable across timeupdate ticks while updating scrub bar, time display, notes toggle, and share timestamp', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    try {
      const trackA = makeTrack();

      const { container } = mount(
        <MemoryRouter initialEntries={['/person/alex-garcia']}>
          <NarrativeAudioProvider>
            <StartPlaybackButton track={trackA} />
            <NarrativeAudioDock />
          </NarrativeAudioProvider>
        </MemoryRouter>
      );

      const audioEl = container.querySelector<HTMLAudioElement>('audio');
      expect(audioEl).not.toBeNull();
      if (audioEl) {
        vi.spyOn(audioEl, 'play').mockResolvedValue(undefined);
        vi.spyOn(audioEl, 'pause').mockImplementation(() => {});
      }

      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="start-track-a"]')?.click();
      });

      const dock = container.querySelector<HTMLElement>('[data-testid="narrative-audio-dock"]');
      expect(dock).not.toBeNull();

      const cxSpy = vi.spyOn(cxModule, 'cx');

      if (audioEl) {
        dispatchTimeUpdate(audioEl, 15);
        dispatchTimeUpdate(audioEl, 42);
        dispatchTimeUpdate(audioEl, 95);
      }

      const renderedClassKeys = cxSpy.mock.calls.map((call) => String(call[1] ?? ''));
      // Dock root, static track metadata, and static playback controls must NOT re-render on timeupdate
      expect(renderedClassKeys).not.toContain('narrative-audio-dock print-hide');
      expect(renderedClassKeys).not.toContain('narrative-audio-dock-title');
      expect(renderedClassKeys).not.toContain('narrative-audio-dock-play');
      expect(renderedClassKeys).not.toContain('narrative-audio-dock-dismiss');
      // Time-subscribed scrub bar and time readout DO update on timeupdate
      expect(renderedClassKeys.some((k) => k.startsWith('narrative-audio-dock-progress-fill'))).toBe(true);
      expect(renderedClassKeys).toContain('narrative-audio-dock-sub');

      // Verify updated DOM values and GPU-composited scaleX progress transform
      const slider = dock?.querySelector<HTMLInputElement>('input[type="range"]');
      expect(slider?.value).toBe('95');
      const progressFill = dock?.querySelector<HTMLElement>('[class*="narrative-audio-dock-progress-fill"]');
      expect(progressFill?.style.width).toBe('');
      expect(progressFill?.style.transform).toContain('scaleX(');
      expect(dock?.textContent).toContain('1:35');
      expect(dock?.textContent).toContain("Editor's Notes");
      expect(dock?.textContent).toContain('↩ Story');

      // Clicking Share in the dock captures exact timestamp (?t=95)
      const shareBtn = dock?.querySelector<HTMLButtonElement>(
        '[data-testid="narrative-audio-dock-share-btn"]'
      );
      expect(shareBtn?.getAttribute('aria-label')).toContain('1:35');
      await act(async () => {
        shareBtn?.click();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      const copiedUrl = String(writeText.mock.calls[0]?.[0] ?? '');
      expect(copiedUrl).toContain('audio=track-a');
      expect(copiedUrl).toContain('t=95');
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
    }
  });

  it('mounts only one NarrativeAudioUrlHydrator per application shell and does not re-run hydration on timeupdate ticks', async () => {
    const parseSpy = vi.spyOn(narrativeAudioShare, 'parseNarrativeAudioDeepLink');
    const { bundle } = compileArchive({
      siteConfig,
      mode: 'public',
      people: [DECEASED_ALEX],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [makeNarrative({ id: 'n_alex_bio', slug: 'alex-garcia-bio', title: 'Alex Biography' })],
    });

    const plugin = createNarrativeAudioPlugin();
    const { container } = mount(
      <KinloomApp
        siteConfig={siteConfig}
        initialBundle={bundle}
        initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
        plugins={[plugin]}
        initialEntries={['/person/alex-garcia?audio=alex-garcia-bio&t=75']}
      />
    );

    await waitForCondition(() => container.querySelector('[data-testid="narrative-audio-dock"]') !== null);

    const dock = container.querySelector<HTMLElement>('[data-testid="narrative-audio-dock"]');
    expect(dock?.textContent).toContain('1:15');
    expect(parseSpy).toHaveBeenCalledTimes(1);

    parseSpy.mockClear();
    const audioEl = container.querySelector<HTMLAudioElement>('audio');
    expect(audioEl).not.toBeNull();
    if (audioEl) {
      dispatchTimeUpdate(audioEl, 80);
      dispatchTimeUpdate(audioEl, 85);
      dispatchTimeUpdate(audioEl, 90);
    }
    expect(parseSpy).toHaveBeenCalledTimes(0);
  });

  it('omits the dock share button on compact mobile viewports (<= 480px)', async () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query === '(max-width: 480px)',
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    try {
      const trackA = makeTrack();
      const { container } = mount(
        <MemoryRouter initialEntries={['/person/alex-garcia']}>
          <NarrativeAudioProvider>
            <StartPlaybackButton track={trackA} />
            <NarrativeAudioDock />
          </NarrativeAudioProvider>
        </MemoryRouter>
      );

      const audioEl = container.querySelector<HTMLAudioElement>('audio');
      expect(audioEl).not.toBeNull();
      if (audioEl) {
        vi.spyOn(audioEl, 'play').mockResolvedValue(undefined);
        vi.spyOn(audioEl, 'pause').mockImplementation(() => {});
      }

      const startBtn = container.querySelector<HTMLButtonElement>('[data-testid="start-track-a"]');
      await act(async () => {
        startBtn?.click();
      });

      const dock = container.querySelector<HTMLElement>('[data-testid="narrative-audio-dock"]');
      expect(dock).not.toBeNull();
      expect(dock?.querySelector('[data-testid="narrative-audio-dock-share-btn"]')).toBeNull();
      expect(dock?.querySelector('[data-testid="narrative-audio-dock-podcast-btn"]')).toBeNull();
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });
});
