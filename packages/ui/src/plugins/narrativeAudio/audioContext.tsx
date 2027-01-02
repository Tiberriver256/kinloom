import type React from 'react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useInRouterContext, useLocation } from 'react-router-dom';
import mediaTransportStyles from '../../components/mediaDownload.module.css';
import { ArchiveDataContext } from '../../context/archiveDataContextCore.js';
import {
  type ActiveNarrativeAudioTrack,
  NARRATIVE_AUDIO_BRIDGE_KEY,
  NARRATIVE_AUDIO_TIME_BRIDGE_KEY,
  NarrativeAudioContext,
  type NarrativeAudioContextValue,
  type NarrativeAudioKind,
  type NarrativeAudioLabels,
  NarrativeAudioTimeContext,
  type NarrativeAudioTrackMeta,
  useNarrativeAudio,
  useNarrativeAudioTime,
} from '../../context/NarrativeAudioContext.js';
import { registerSiblingPluginHost, usePublishPluginBridge } from '../../context/pluginBridge.js';
import { buildSafeMediaSessionArtwork, useMediaSession } from '../../hooks/useMediaSession.js';
import { cx } from '../../lib/cx.js';
import { parseNarrativeAudioDeepLink, resolveNarrativeAudioTrackFromBundle } from './narrativeAudioShare.js';

export type {
  ActiveNarrativeAudioTrack,
  NarrativeAudioContextValue,
  NarrativeAudioKind,
  NarrativeAudioLabels,
  NarrativeAudioTrackMeta,
};
export { NarrativeAudioTimeContext, useNarrativeAudio, useNarrativeAudioTime };

const NARRATIVE_AUDIO_KIND_LABELS: Readonly<Record<NarrativeAudioKind, NarrativeAudioLabels>> = {
  biography: {
    marginLabel: 'Listen to Biography',
    dockLabel: 'Biography Narration',
    returnLabel: '↩ Biography',
  },
  family_story: {
    marginLabel: 'Listen to Story',
    dockLabel: 'Story Narration',
    returnLabel: '↩ Story',
  },
  research_note: {
    marginLabel: 'Listen to Research Note',
    dockLabel: 'Research Note Narration',
    returnLabel: '↩ Note',
  },
  memoir: {
    marginLabel: 'Listen to Memoir',
    dockLabel: 'Memoir Narration',
    returnLabel: '↩ Memoir',
  },
};

export function resolveNarrativeAudioLabels(
  track: Pick<ActiveNarrativeAudioTrack, 'narrativeKind' | 'customLabel'>
): NarrativeAudioLabels {
  const custom = track.customLabel?.trim();
  if (custom) {
    return {
      marginLabel: `Listen to ${custom}`,
      dockLabel: `${custom} Narration`,
      returnLabel: `↩ ${custom}`,
    };
  }
  const kind: NarrativeAudioKind = track.narrativeKind;
  switch (kind) {
    case 'biography':
    case 'family_story':
    case 'research_note':
    case 'memoir':
      return NARRATIVE_AUDIO_KIND_LABELS[kind];
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export interface NarrativeAudioPluginOptions {
  /** Plugin id override. Defaults to `'kinloom-narrative-audio'`. */
  readonly id?: string;
  /** Default story voice label when not specified on the narrative extension. Defaults to `'Charon'`. */
  readonly defaultStoryVoice?: string;
  /** Default editor's notes voice label when not specified on the narrative extension. Defaults to `'Kore'`. */
  readonly defaultNotesVoice?: string;
}

export const DEFAULT_LISTEN_STEP_ID = 'kinloom-narrative-audio:listen-biography';

export const NARRATIVE_PLAYBACK_SPEEDS = [1, 1.25, 1.5] as const;

const AUDIO_LOAD_ERROR_MESSAGE =
  'Audio narration could not be loaded. Check your connection or sign-in session and try again.';
const MAX_SAFE_AUDIO_SEEK_SECONDS = 86_400;

function clampAudioSeekSeconds(seconds: number, candidateDuration: number | null | undefined): number {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 0;
  }
  const max =
    typeof candidateDuration === 'number' && Number.isFinite(candidateDuration) && candidateDuration > 0
      ? Math.min(candidateDuration, MAX_SAFE_AUDIO_SEEK_SECONDS)
      : MAX_SAFE_AUDIO_SEEK_SECONDS;
  return Math.max(0, Math.min(seconds, max));
}

export const NarrativeAudioProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const archiveData = useContext(ArchiveDataContext);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [activeTrack, setActiveTrack] = useState<ActiveNarrativeAudioTrack | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const currentTimeRef = useRef(0);
  const [measuredDuration, setMeasuredDuration] = useState<number | null>(null);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const pendingSeekRef = useRef<number | null>(null);
  const pendingMetadataSeekRef = useRef<number | null>(null);

  const duration = measuredDuration ?? activeTrack?.duration ?? 0;

  const updateCurrentTime = useCallback((nextTime: number) => {
    currentTimeRef.current = nextTime;
    setCurrentTime(nextTime);
  }, []);

  const getCurrentTime = useCallback(() => currentTimeRef.current, []);

  const safePlay = useCallback((el: HTMLAudioElement) => {
    try {
      const result = el.play();
      if (result && typeof result.catch === 'function') {
        result.catch((err: unknown) => {
          const name = err instanceof Error ? err.name : '';
          const message = err instanceof Error ? err.message : '';
          if (name === 'NotAllowedError') {
            setIsPlaying(false);
            return;
          }
          if (name === 'AbortError' || /not implemented/i.test(message)) {
            return;
          }
          setIsPlaying(false);
          setPlaybackError(AUDIO_LOAD_ERROR_MESSAGE);
        });
      }
    } catch {
      // jsdom does not implement HTMLMediaElement.prototype.play
    }
  }, []);

  const safePause = useCallback((el: HTMLAudioElement) => {
    try {
      el.pause();
    } catch {
      // jsdom does not implement HTMLMediaElement.prototype.pause
    }
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-apply playbackRate when activeTrack mounts or changes
  useEffect(() => {
    const el = audioRef.current;
    if (!el) {
      return;
    }
    el.playbackRate = playbackRate;
  }, [playbackRate, activeTrack]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !activeTrack) {
      return;
    }
    if (pendingSeekRef.current !== null) {
      const target = pendingSeekRef.current;
      pendingSeekRef.current = null;
      el.currentTime = target;
      updateCurrentTime(target);
      if (el.readyState >= 1) {
        pendingMetadataSeekRef.current = null;
      }
    }
    if (isPlaying) {
      safePlay(el);
    } else {
      safePause(el);
    }
  }, [activeTrack, isPlaying, safePlay, safePause, updateCurrentTime]);

  const toggleTrack = useCallback(
    (track: ActiveNarrativeAudioTrack) => {
      setPlaybackError(null);
      if (activeTrack?.narrativeId === track.narrativeId) {
        setIsPlaying((prev) => !prev);
        return;
      }
      setActiveTrack(track);
      setMeasuredDuration(track.duration);
      updateCurrentTime(0);
      pendingSeekRef.current = 0;
      pendingMetadataSeekRef.current = null;
      setIsPlaying(true);
    },
    [activeTrack, updateCurrentTime]
  );

  const togglePlayPause = useCallback(() => {
    if (!activeTrack) {
      return;
    }
    setPlaybackError(null);
    setIsPlaying((prev) => !prev);
  }, [activeTrack]);

  const seek = useCallback(
    (seconds: number) => {
      const clamped = clampAudioSeekSeconds(seconds, duration);
      updateCurrentTime(clamped);
      if (audioRef.current) {
        audioRef.current.currentTime = clamped;
      }
    },
    [duration, updateCurrentTime]
  );

  const seekTrack = useCallback(
    (track: ActiveNarrativeAudioTrack, seconds: number, autoPlay = false) => {
      setPlaybackError(null);
      const clamped = clampAudioSeekSeconds(seconds, track.duration);
      if (activeTrack?.narrativeId === track.narrativeId) {
        seek(clamped);
        if (autoPlay) {
          setIsPlaying(true);
        } else {
          setIsPlaying(false);
        }
        return;
      }
      setActiveTrack(track);
      setMeasuredDuration(track.duration);
      updateCurrentTime(clamped);
      pendingSeekRef.current = clamped;
      pendingMetadataSeekRef.current = clamped;
      setIsPlaying(autoPlay);
    },
    [activeTrack, seek, updateCurrentTime]
  );

  const skip = useCallback(
    (deltaSeconds: number) => {
      seek(currentTimeRef.current + deltaSeconds);
    },
    [seek]
  );

  const cycleSpeed = useCallback(() => {
    setPlaybackRate((prev) => {
      const idx = NARRATIVE_PLAYBACK_SPEEDS.indexOf(prev as (typeof NARRATIVE_PLAYBACK_SPEEDS)[number]);
      return NARRATIVE_PLAYBACK_SPEEDS[(idx + 1) % NARRATIVE_PLAYBACK_SPEEDS.length] ?? 1;
    });
  }, []);

  const dismiss = useCallback(() => {
    if (audioRef.current) {
      safePause(audioRef.current);
      audioRef.current.currentTime = 0;
    }
    setIsPlaying(false);
    setPlaybackError(null);
    setActiveTrack(null);
    updateCurrentTime(0);
    setMeasuredDuration(null);
    pendingSeekRef.current = null;
    pendingMetadataSeekRef.current = null;
  }, [safePause, updateCurrentTime]);

  const archiveTitle = archiveData?.siteConfig.site.title || 'Kinloom';
  const mediaSessionArtwork = useMemo(
    () =>
      buildSafeMediaSessionArtwork({
        candidateUrl: activeTrack?.artworkUrl,
        isLivingSubject: activeTrack?.isLivingSubject,
        baseUrl: archiveData?.baseUrl,
      }),
    [activeTrack?.artworkUrl, activeTrack?.isLivingSubject, archiveData?.baseUrl]
  );

  const mediaSessionHandlers = useMemo(
    () => ({
      play: () => {
        if (!activeTrack) {
          return;
        }
        setPlaybackError(null);
        setIsPlaying(true);
      },
      pause: () => {
        setIsPlaying(false);
      },
      seekbackward: (details?: MediaSessionActionDetails) => {
        skip(-(details?.seekOffset ?? 15));
      },
      seekforward: (details?: MediaSessionActionDetails) => {
        skip(details?.seekOffset ?? 15);
      },
      seekto: (details?: MediaSessionActionDetails) => {
        if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
          seek(details.seekTime);
        }
      },
    }),
    [activeTrack, seek, skip]
  );

  useMediaSession({
    active: activeTrack !== null,
    title: activeTrack?.narrativeTitle ?? '',
    artist:
      activeTrack && activeTrack.isLivingSubject === false && activeTrack.personName
        ? activeTrack.personName
        : archiveTitle,
    album: archiveTitle,
    artwork: mediaSessionArtwork,
    playbackState: activeTrack === null ? 'none' : isPlaying ? 'playing' : 'paused',
    duration,
    position: currentTime,
    playbackRate,
    handlers: mediaSessionHandlers,
  });

  const ctxValue = useMemo<NarrativeAudioContextValue>(
    () => ({
      activeTrack,
      isPlaying,
      playbackError,
      duration,
      playbackRate,
      getCurrentTime,
      toggleTrack,
      togglePlayPause,
      seek,
      seekTrack,
      skip,
      cycleSpeed,
      dismiss,
    }),
    [
      activeTrack,
      isPlaying,
      playbackError,
      duration,
      playbackRate,
      getCurrentTime,
      toggleTrack,
      togglePlayPause,
      seek,
      seekTrack,
      skip,
      cycleSpeed,
      dismiss,
    ]
  );

  return (
    <NarrativeAudioContext.Provider value={ctxValue}>
      <NarrativeAudioTimeContext.Provider value={currentTime}>
        {children}
        {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: persistent hidden audio element controlled by custom player buttons */}
        <audio
          ref={audioRef}
          src={activeTrack?.src}
          preload="metadata"
          className={cx(mediaTransportStyles, 'narrative-audio-hidden-el')}
          aria-hidden="true"
          onTimeUpdate={(event) => {
            updateCurrentTime(event.currentTarget.currentTime);
          }}
          onLoadedMetadata={(event) => {
            setPlaybackError(null);
            const d = event.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) {
              setMeasuredDuration(d);
            }
            if (pendingMetadataSeekRef.current !== null) {
              const rawTarget = pendingMetadataSeekRef.current;
              pendingMetadataSeekRef.current = null;
              const clamped = clampAudioSeekSeconds(rawTarget, d);
              event.currentTarget.currentTime = clamped;
              updateCurrentTime(clamped);
            }
          }}
          onCanPlay={() => {
            setPlaybackError(null);
          }}
          onEnded={() => {
            setIsPlaying(false);
          }}
          onError={() => {
            setIsPlaying(false);
            setPlaybackError(AUDIO_LOAD_ERROR_MESSAGE);
          }}
        />
      </NarrativeAudioTimeContext.Provider>
    </NarrativeAudioContext.Provider>
  );
};

const NarrativeAudioBridgePublisher: React.FC = () => {
  const audio = useContext(NarrativeAudioContext);
  const currentTime = useContext(NarrativeAudioTimeContext);
  usePublishPluginBridge(NARRATIVE_AUDIO_BRIDGE_KEY, audio);
  usePublishPluginBridge(NARRATIVE_AUDIO_TIME_BRIDGE_KEY, currentTime);
  return null;
};

const NarrativeAudioSiblingHost: React.FC = () => (
  <NarrativeAudioProvider>
    <NarrativeAudioBridgePublisher />
  </NarrativeAudioProvider>
);

registerSiblingPluginHost(NarrativeAudioProvider, () => <NarrativeAudioSiblingHost />);

interface NarrativeAudioUrlHydratorProps {
  readonly defaultStoryVoice?: string | undefined;
  readonly defaultNotesVoice?: string | undefined;
}

const NarrativeAudioUrlHydratorInner: React.FC<NarrativeAudioUrlHydratorProps> = ({
  defaultStoryVoice,
  defaultNotesVoice,
}) => {
  const location = useLocation();
  const archiveData = useContext(ArchiveDataContext);
  const audio = useNarrativeAudio();
  const lastHydratedKeyRef = useRef<string | null>(null);
  const seekTrack = audio?.seekTrack;
  const bundle = archiveData?.bundle;
  const siteConfig = archiveData?.siteConfig;
  const baseUrl = archiveData?.baseUrl ?? '/';

  useEffect(() => {
    if (!seekTrack || !bundle) {
      return;
    }
    const routeKey = `${location.pathname}${location.search}`;
    if (lastHydratedKeyRef.current === routeKey) {
      return;
    }
    const parsed = parseNarrativeAudioDeepLink(location.search);
    if (!parsed) {
      return;
    }
    lastHydratedKeyRef.current = routeKey;
    const track = resolveNarrativeAudioTrackFromBundle({
      bundle,
      siteConfig,
      baseUrl,
      audioParam: parsed.audio,
      defaultStoryVoice,
      defaultNotesVoice,
    });
    if (!track) {
      return;
    }
    seekTrack(track, parsed.timeSeconds, false);
  }, [
    seekTrack,
    bundle,
    siteConfig,
    baseUrl,
    location.pathname,
    location.search,
    defaultStoryVoice,
    defaultNotesVoice,
  ]);

  return null;
};

/**
 * Router-safe URL deep-link hydrator for `?audio=<narrativeSlugOrId>&t=<seconds>`.
 * Cues the matching non-living narrative track at the clamped timestamp without auto-playing.
 */
export const NarrativeAudioUrlHydrator: React.FC<NarrativeAudioUrlHydratorProps> = (props) => {
  const inRouter = useInRouterContext();
  if (!inRouter) {
    return null;
  }
  return <NarrativeAudioUrlHydratorInner {...props} />;
};
