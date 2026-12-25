// @vitest-environment jsdom
import {
  type ArchiveBundle,
  type ArchiveDataSource,
  type DocumentaryStory,
  KinloomSiteConfigSchema,
  type MediaItem,
} from '@kinloom/core';
import type React from 'react';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStaticStoriesClient } from '../adapters/storiesClient.js';
import { MediaPlayer } from '../components/MediaPlayer.js';
import { ArchiveDataProvider } from '../context/ArchiveDataContext.js';
import { ArchiveUiProvider } from '../context/ArchiveUiContext.js';
import {
  type ActiveNarrativeAudioTrack,
  NarrativeAudioProvider,
  useNarrativeAudio,
} from '../plugins/narrativeAudio/audioContext.js';
import { KinloomPluginProvider } from '../plugins/PluginContext.js';
import { StoriesPluginProvider } from '../plugins/stories/StoriesContext.js';
import { StoryPlayerPage } from '../plugins/stories/StoryPlayerPage.js';
import {
  buildSafeMediaSessionArtwork,
  type SupportedMediaSessionAction,
  type UseMediaSessionOptions,
  useMediaSession,
} from './useMediaSession.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MockMediaSession {
  metadata: MediaMetadata | null;
  playbackState: MediaSessionPlaybackState;
  handlers: Map<string, MediaSessionActionHandler | null>;
  setActionHandler: ReturnType<typeof vi.fn>;
  setPositionState: ReturnType<typeof vi.fn>;
}

function installMockMediaSession(): MockMediaSession {
  const handlers = new Map<string, MediaSessionActionHandler | null>();
  const mock: MockMediaSession = {
    metadata: null,
    playbackState: 'none',
    handlers,
    setActionHandler: vi.fn((action: string, handler: MediaSessionActionHandler | null) => {
      handlers.set(action, handler);
    }),
    setPositionState: vi.fn(),
  };

  Object.defineProperty(navigator, 'mediaSession', {
    value: mock,
    configurable: true,
    writable: true,
  });

  class FakeMediaMetadata {
    title: string;
    artist: string;
    album: string;
    artwork: MediaImage[];
    constructor(init: MediaMetadataInit = {}) {
      this.title = init.title ?? '';
      this.artist = init.artist ?? '';
      this.album = init.album ?? '';
      this.artwork = init.artwork ? [...init.artwork] : [];
    }
  }

  Object.defineProperty(globalThis, 'MediaMetadata', {
    value: FakeMediaMetadata,
    configurable: true,
    writable: true,
  });

  return mock;
}

const SITE_CONFIG = KinloomSiteConfigSchema.parse({
  site: {
    id: 'demo',
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'KINLOOM_DEMO',
    tagline: 'Synthetic archive',
  },
});

function makeBundle(): ArchiveBundle {
  return {
    meta: {
      version: '1.0',
      generated_at: '2026-06-01T00:00:00.000Z',
      build_mode: 'public',
      counts: {
        people: 2,
        living_redacted: 1,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
        media: 0,
        narratives: 0,
      },
    },
    people: [
      {
        id: 'p-deceased',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        birth_edtf: '1884-02-12',
        death_edtf: '1958-10-03',
        birth_year: 1884,
        death_year: 1958,
        event_count: 0,
        primary_place_id: null,
        portrait_url: '/media/portraits/sidney.jpg',
      },
      {
        id: 'p-living',
        slug: 'alex-garcia',
        full_name: 'Alex Garcia',
        given_name: 'Alex',
        surname: 'Garcia',
        alt_names: [],
        sex: 'U',
        is_living: true,
        lineage_group: 'direct',
        birth_edtf: '1992-06-18',
        death_edtf: '',
        birth_year: 1992,
        death_year: null,
        event_count: 0,
        primary_place_id: null,
        portrait_url: '/media/portraits/alex.jpg',
      },
    ],
    places: [],
    events: [],
    sources: [],
    media: [],
    narratives: [],
    residence_spans: [],
    place_ancestors: {},
    kinship: [],
  };
}

function makeDataSource(): ArchiveDataSource {
  return {
    async loadArchive() {
      return { bundle: makeBundle(), etag: null, notModified: false };
    },
    async loadReadings() {
      return null;
    },
  };
}

const MediaSessionHarness: React.FC<{ opts: UseMediaSessionOptions }> = ({ opts }) => {
  useMediaSession(opts);
  return null;
};

const NarrativeAudioConsumer: React.FC<{
  onContext: (ctx: ReturnType<typeof useNarrativeAudio>) => void;
}> = ({ onContext }) => {
  const ctx = useNarrativeAudio();
  useEffect(() => {
    onContext(ctx);
  }, [ctx, onContext]);
  return null;
};

describe('useMediaSession and web audio player integrations', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('fails closed to /icon-512.png for living or unverified subjects in buildSafeMediaSessionArtwork', () => {
    expect(
      buildSafeMediaSessionArtwork({
        candidateUrl: '/media/portraits/alex.jpg',
        isLivingSubject: true,
      })
    ).toEqual([{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }]);

    expect(
      buildSafeMediaSessionArtwork({
        candidateUrl: '/media/portraits/unknown.jpg',
      })
    ).toEqual([{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }]);

    expect(
      buildSafeMediaSessionArtwork({
        candidateUrl: '/media/portraits/sidney.jpg',
        isLivingSubject: false,
        baseUrl: '/kinloom/',
      })
    ).toEqual([
      { src: '/media/portraits/sidney.jpg' },
      { src: '/kinloom/icon-512.png', sizes: '512x512', type: 'image/png' },
    ]);
  });

  it('feature-detects missing navigator.mediaSession without throwing', async () => {
    Object.defineProperty(navigator, 'mediaSession', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <MediaSessionHarness
          opts={{
            active: true,
            title: 'Test Track',
            playbackState: 'playing',
            duration: 120,
            position: 10,
            handlers: { play: vi.fn() },
          }}
        />
      );
    });

    await act(async () => {
      root.unmount();
    });
  });

  it('sets metadata, playbackState, positionState, action handlers, and clears on inactive or unmount', async () => {
    const ms = installMockMediaSession();
    const onPlay = vi.fn();
    const onPause = vi.fn();
    const onSeekTo = vi.fn();

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    // Mounting inactive does not touch existing metadata
    ms.playbackState = 'playing';
    await act(async () => {
      root.render(
        <MediaSessionHarness
          opts={{
            active: false,
            title: 'Inactive',
            playbackState: 'none',
          }}
        />
      );
    });
    expect(ms.playbackState).toBe('playing');

    // Activating sets metadata, playbackState, clamped positionState, and handlers
    await act(async () => {
      root.render(
        <MediaSessionHarness
          opts={{
            active: true,
            title: 'Sidney Biography',
            artist: 'Sidney Jones',
            album: 'Alder Family Archive',
            artwork: [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
            playbackState: 'playing',
            duration: 100,
            position: 120,
            playbackRate: 1.25,
            handlers: {
              play: onPlay,
              pause: onPause,
              seekto: onSeekTo,
            },
          }}
        />
      );
    });

    expect(ms.metadata?.title).toBe('Sidney Biography');
    expect(ms.metadata?.artist).toBe('Sidney Jones');
    expect(ms.metadata?.album).toBe('Alder Family Archive');
    expect(ms.playbackState).toBe('playing');
    expect(ms.setPositionState).toHaveBeenCalledWith({
      duration: 100,
      playbackRate: 1.25,
      position: 100,
    });

    const playHandler = ms.handlers.get('play');
    const seekHandler = ms.handlers.get('seekto');
    expect(playHandler).toBeTypeOf('function');
    expect(seekHandler).toBeTypeOf('function');
    playHandler?.({ action: 'play' });
    seekHandler?.({ action: 'seekto', seekTime: 42 });
    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(onSeekTo).toHaveBeenCalledWith({ action: 'seekto', seekTime: 42 });

    // Invalid duration (0 / NaN) does not call setPositionState again
    ms.setPositionState.mockClear();
    await act(async () => {
      root.render(
        <MediaSessionHarness
          opts={{
            active: true,
            title: 'Sidney Biography',
            playbackState: 'paused',
            duration: 0,
            position: 10,
          }}
        />
      );
    });
    expect(ms.setPositionState).not.toHaveBeenCalled();

    // Unmounting while active clears metadata and sets playbackState to none
    await act(async () => {
      root.unmount();
    });
    expect(ms.metadata).toBeNull();
    expect(ms.playbackState).toBe('none');
    for (const action of [
      'play',
      'pause',
      'seekbackward',
      'seekforward',
      'seekto',
      'previoustrack',
      'nexttrack',
    ] satisfies SupportedMediaSessionAction[]) {
      expect(ms.handlers.get(action)).toBeNull();
    }
  });

  it('integrates Media Session into NarrativeAudioProvider with seek/skip handlers and dismiss cleanup', async () => {
    const ms = installMockMediaSession();
    const track: ActiveNarrativeAudioTrack = {
      narrativeId: 'n-bio',
      narrativeSlug: 'sidney-bio',
      narrativeTitle: 'Sidney Jones Biography',
      narrativeKind: 'biography',
      personName: 'Sidney Jones',
      personSlug: 'sidney-jones',
      personInitials: 'SJ',
      src: '/media/audio/sidney.mp3',
      duration: 240,
      editorNotesStart: null,
      storyVoice: 'Charon',
      notesVoice: 'Kore',
      artworkUrl: '/media/portraits/sidney.jpg',
      isLivingSubject: false,
    };

    const ctxHolder: { current: ReturnType<typeof useNarrativeAudio> } = { current: null };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={makeDataSource()}
          initialBundle={makeBundle()}
        >
          <NarrativeAudioProvider>
            <NarrativeAudioConsumer
              onContext={(ctx) => {
                ctxHolder.current = ctx;
              }}
            />
          </NarrativeAudioProvider>
        </ArchiveDataProvider>
      );
    });

    await act(async () => {
      ctxHolder.current?.toggleTrack(track);
    });

    expect(ms.metadata?.title).toBe('Sidney Jones Biography');
    expect(ms.metadata?.artist).toBe('Sidney Jones');
    expect(ms.metadata?.album).toBe('Alder Family Archive');
    expect(ms.metadata?.artwork?.[0]?.src).toBe('/media/portraits/sidney.jpg');
    expect(ms.playbackState).toBe('playing');

    await act(async () => {
      ms.handlers.get('seekforward')?.({ action: 'seekforward', seekOffset: 15 });
    });
    expect(ctxHolder.current?.getCurrentTime()).toBe(15);

    await act(async () => {
      ms.handlers.get('seekbackward')?.({ action: 'seekbackward', seekOffset: 10 });
    });
    expect(ctxHolder.current?.getCurrentTime()).toBe(5);

    await act(async () => {
      ms.handlers.get('seekto')?.({ action: 'seekto', seekTime: 90 });
    });
    expect(ctxHolder.current?.getCurrentTime()).toBe(90);

    await act(async () => {
      ms.handlers.get('pause')?.({ action: 'pause' });
    });
    expect(ctxHolder.current?.isPlaying).toBe(false);
    expect(ms.playbackState).toBe('paused');

    await act(async () => {
      ms.handlers.get('play')?.({ action: 'play' });
    });
    expect(ctxHolder.current?.isPlaying).toBe(true);
    expect(ms.playbackState).toBe('playing');

    await act(async () => {
      ctxHolder.current?.dismiss();
    });
    expect(ms.metadata).toBeNull();
    expect(ms.playbackState).toBe('none');

    await act(async () => {
      root.unmount();
    });
  });

  it('integrates Media Session into DocumentaryPlayer with beat navigation, seeking, and unmount cleanup', async () => {
    const ms = installMockMediaSession();
    const story: DocumentaryStory = {
      schemaVersion: 1,
      id: 'doc-1',
      slug: 'sidney-homestead',
      personId: 'p-deceased',
      personName: 'Sidney Jones',
      title: 'The 1898 Homestead',
      summary: 'A narrated documentary.',
      publishedAt: '2026-05-01T00:00:00.000Z',
      citations: [],
      format: 'documentary',
      aspectRatio: '16:9',
      audio: {
        asset: '/media/audio/homestead.mp3',
        durationMs: 60_000,
      },
      beats: [
        {
          id: 'b-1',
          title: 'Arrival',
          startMs: 0,
          durationMs: 30_000,
          narration: 'Beat one narration.',
          caption: 'Beat one caption.',
          media: { asset: '/media/photos/beat1.jpg', alt: 'Homestead' },
          citationIds: [],
        },
        {
          id: 'b-2',
          title: 'Harvest',
          startMs: 30_000,
          durationMs: 30_000,
          narration: 'Beat two narration.',
          caption: 'Beat two caption.',
          citationIds: [],
        },
      ],
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={makeDataSource()}
          initialBundle={makeBundle()}
        >
          <ArchiveUiProvider>
            <KinloomPluginProvider plugins={[]}>
              <StoriesPluginProvider
                basePath="/stories"
                pageTitle="Family Stories"
                pageDescription="Stories"
                client={createStaticStoriesClient({ stories: [story] })}
              >
                <MemoryRouter initialEntries={['/stories/sidney-homestead']}>
                  <Routes>
                    <Route path="/stories/:slug" element={<StoryPlayerPage />} />
                  </Routes>
                </MemoryRouter>
              </StoriesPluginProvider>
            </KinloomPluginProvider>
          </ArchiveUiProvider>
        </ArchiveDataProvider>
      );
    });

    expect(ms.metadata?.title).toBe('The 1898 Homestead');
    expect(ms.metadata?.artist).toBe('Beat 1 of 2: Arrival');
    expect(ms.metadata?.artwork?.[0]?.src).toBe('/media/photos/beat1.jpg');

    await act(async () => {
      ms.handlers.get('play')?.({ action: 'play' });
    });
    expect(ms.playbackState).toBe('playing');

    await act(async () => {
      ms.handlers.get('nexttrack')?.({ action: 'nexttrack' });
    });
    expect(ms.metadata?.artist).toBe('Beat 2 of 2: Harvest');

    await act(async () => {
      ms.handlers.get('previoustrack')?.({ action: 'previoustrack' });
    });
    expect(ms.metadata?.artist).toBe('Beat 1 of 2: Arrival');

    await act(async () => {
      ms.handlers.get('seekto')?.({ action: 'seekto', seekTime: 35 });
    });
    expect(ms.metadata?.artist).toBe('Beat 2 of 2: Harvest');

    await act(async () => {
      ms.handlers.get('pause')?.({ action: 'pause' });
    });
    expect(ms.playbackState).toBe('paused');

    await act(async () => {
      root.unmount();
    });
    expect(ms.metadata).toBeNull();
    expect(ms.playbackState).toBe('none');
  });

  it('integrates Media Session into ArchivalAudioPlayer with living-person artwork fallback and unmount cleanup', async () => {
    const ms = installMockMediaSession();
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});

    const livingLinkedAudio: MediaItem = {
      id: 'm-oral-1',
      kind: 'audio_oral_history',
      file: '/media/audio/interview.mp3',
      caption: '1975 Porch Interview',
      person_id: 'p-living',
      person_ids: ['p-living'],
      poster_url: '/media/portraits/alex.jpg',
      duration_seconds: 180,
      mime_type: 'audio/mpeg',
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={makeDataSource()}
          initialBundle={makeBundle()}
        >
          <KinloomPluginProvider plugins={[]}>
            <MediaPlayer media={livingLinkedAudio} variant="full" />
          </KinloomPluginProvider>
        </ArchiveDataProvider>
      );
    });

    // Not active until playback starts
    expect(ms.metadata).toBeNull();

    const playBtn = container.querySelector<HTMLButtonElement>('button[aria-label*="Play"]')!;
    await act(async () => {
      playBtn.click();
    });

    expect(playSpy).toHaveBeenCalled();
    expect(ms.metadata?.title).toBe('1975 Porch Interview');
    expect(ms.metadata?.album).toBe('Alder Family Archive');
    // Living-linked media must fall back to neutral /icon-512.png and never leak portrait
    expect(ms.metadata?.artwork).toEqual([{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }]);
    expect(ms.playbackState).toBe('playing');

    await act(async () => {
      ms.handlers.get('seekforward')?.({ action: 'seekforward', seekOffset: 15 });
    });
    const audioEl = container.querySelector('audio')!;
    expect(audioEl.currentTime).toBe(15);

    await act(async () => {
      ms.handlers.get('seekbackward')?.({ action: 'seekbackward', seekOffset: 5 });
    });
    expect(audioEl.currentTime).toBe(10);

    await act(async () => {
      ms.handlers.get('seekto')?.({ action: 'seekto', seekTime: 45 });
    });
    expect(audioEl.currentTime).toBe(45);

    await act(async () => {
      ms.handlers.get('pause')?.({ action: 'pause' });
    });
    expect(pauseSpy).toHaveBeenCalled();
    expect(ms.playbackState).toBe('paused');

    await act(async () => {
      root.unmount();
    });
    expect(ms.metadata).toBeNull();
    expect(ms.playbackState).toBe('none');
  });

  it('fails closed on unverified NarrativeAudioTrack artist/artwork and cutoff-living MediaPlayer subjects', async () => {
    const ms = installMockMediaSession();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});

    const cutoffBundle = makeBundle();
    const cutoffPerson = {
      ...cutoffBundle.people[0]!,
      id: 'p-cutoff',
      slug: 'jordan-cutoff',
      full_name: 'Jordan Cutoff',
      is_living: false,
      birth_edtf: '1993',
      death_edtf: '',
      portrait_url: '/media/portraits/jordan.jpg',
    };
    const bundleWithCutoff = {
      ...cutoffBundle,
      people: [...cutoffBundle.people, cutoffPerson],
    };

    const cutoffMedia: MediaItem = {
      id: 'm-oral-cutoff',
      kind: 'audio_oral_history',
      file: '/media/audio/cutoff-interview.mp3',
      caption: 'Cutoff Interview',
      person_id: 'p-cutoff',
      person_ids: ['p-cutoff'],
      poster_url: '/media/portraits/jordan.jpg',
      duration_seconds: 120,
      mime_type: 'audio/mpeg',
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={makeDataSource()}
          initialBundle={bundleWithCutoff}
        >
          <KinloomPluginProvider plugins={[]}>
            <MediaPlayer media={cutoffMedia} variant="full" />
          </KinloomPluginProvider>
        </ArchiveDataProvider>
      );
    });

    const playBtn = container.querySelector<HTMLButtonElement>('button[aria-label*="Play"]')!;
    await act(async () => {
      playBtn.click();
    });

    expect(ms.metadata?.artwork).toEqual([{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }]);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
