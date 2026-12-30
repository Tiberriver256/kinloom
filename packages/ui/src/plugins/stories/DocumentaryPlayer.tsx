import { type DocumentaryStory, resolveEffectiveLiving, type StoryCitation } from '@kinloom/core';
import type React from 'react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AudioScrubBar } from '../../components/AudioScrubBar.js';
import { useOptionalArchiveUiState } from '../../context/ArchiveUiContext.js';
import { ArchiveDataContext } from '../../context/archiveDataContextCore.js';
import { buildSafeMediaSessionArtwork, useMediaSession } from '../../hooks/useMediaSession.js';
import { cx } from '../../lib/cx.js';
import {
  clampBeatIndex,
  formatStoryClockMs,
  formatStoryDurationLabel,
  resolveDocumentaryBeatAtTime,
  resolveStoryTotalDurationMs,
} from '../../lib/storiesModel.js';
import styles from './Stories.module.css';
import { BeatCitationPills, isEditableEventTarget, useStoryUrlSync } from './StoryPlayerShared.js';
import {
  formatStoryMediaAlt,
  resolveHalfOpenWordIndex,
  STORY_PLAYBACK_RATES,
  type StoryPlaybackRate,
} from './storyDraftHelpers.js';

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent): void => setReduced(event.matches);
    mq.addEventListener?.('change', onChange);
    return (): void => {
      mq.removeEventListener?.('change', onChange);
    };
  }, []);
  return reduced;
}

/**
 * Optically centered Play / Pause SVG icon:
 * Play polygon `points="5,2.8 14,8 5,13.2"` shifts +16.67% rightward so its centroid sits at `(8, 8)`.
 */
const StoryPlayPauseIcon: React.FC<{ readonly playing: boolean }> = ({ playing }) => (
  <svg
    className={cx(styles, 'player-play-icon')}
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
    data-icon={playing ? 'pause' : 'play'}
  >
    {playing ? (
      <>
        <rect x="4.25" y="3" width="2.5" height="10" rx="0.75" />
        <rect x="9.25" y="3" width="2.5" height="10" rx="0.75" />
      </>
    ) : (
      <polygon points="5,2.8 14,8 5,13.2" />
    )}
  </svg>
);

export const DocumentaryPlayer: React.FC<{
  readonly story: DocumentaryStory;
  readonly citationsById: ReadonlyMap<string, StoryCitation>;
}> = ({ story, citationsById }) => {
  const archiveData = useContext(ArchiveDataContext);
  const archiveUiState = useOptionalArchiveUiState();
  const singleKeyShortcutsEnabled = archiveUiState?.singleKeyShortcutsEnabled ?? true;
  const reducedMotion = usePrefersReducedMotion();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [captionsVisible, setCaptionsVisible] = useState(true);
  const [playbackRate, setPlaybackRate] = useState<StoryPlaybackRate>(1);
  const [audioError, setAudioError] = useState<string | null>(null);

  const applyBeatIndexFromUrl = useCallback(
    (nextIndex: number) => {
      const clamped = clampBeatIndex(nextIndex, story.beats.length);
      setBeatIndex(clamped);
      const target = story.beats[clamped];
      if (target) {
        setElapsedMs(target.startMs);
        if (audioRef.current) {
          audioRef.current.currentTime = target.startMs / 1000;
        }
      }
    },
    [story.beats]
  );

  const { initialIndex, commitIndexToUrl } = useStoryUrlSync(
    'beat',
    story.beats.length,
    applyBeatIndexFromUrl
  );
  const [beatIndex, setBeatIndex] = useState(initialIndex);
  const [elapsedMs, setElapsedMs] = useState(() => story.beats[initialIndex]?.startMs ?? 0);

  const activeBeat = story.beats[beatIndex] ?? story.beats[0];
  const isPortrait = story.aspectRatio === '9:16';
  const totalDurationMs = useMemo(() => resolveStoryTotalDurationMs(story), [story]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  const cyclePlaybackRate = useCallback(() => {
    setPlaybackRate((prev) => {
      const idx = STORY_PLAYBACK_RATES.indexOf(prev);
      return STORY_PLAYBACK_RATES[(idx + 1) % STORY_PLAYBACK_RATES.length] ?? 1;
    });
  }, []);

  const seekToTimeMs = useCallback(
    (rawMs: number) => {
      const clampedMs = Math.max(0, totalDurationMs > 0 ? Math.min(totalDurationMs, rawMs) : rawMs);
      setElapsedMs(clampedMs);
      const nextBeatIdx = resolveDocumentaryBeatAtTime(story, clampedMs);
      setBeatIndex(nextBeatIdx);
      commitIndexToUrl(nextBeatIdx);
      if (audioRef.current) {
        audioRef.current.currentTime = clampedMs / 1000;
      }
    },
    [story, totalDurationMs, commitIndexToUrl]
  );

  const selectBeat = useCallback(
    (nextIndex: number) => {
      const clamped = clampBeatIndex(nextIndex, story.beats.length);
      setBeatIndex(clamped);
      commitIndexToUrl(clamped);
      const target = story.beats[clamped];
      if (target) {
        setElapsedMs(target.startMs);
        if (audioRef.current) {
          audioRef.current.currentTime = target.startMs / 1000;
        }
      }
    },
    [story.beats, commitIndexToUrl]
  );

  const togglePlay = useCallback(() => {
    setAudioError(null);
    setPlaying((prev) => {
      const next = !prev;
      if (audioRef.current) {
        if (next) {
          void audioRef.current.play().catch(() => {});
        } else {
          audioRef.current.pause();
        }
      }
      return next;
    });
  }, []);

  const storyPerson = story.personId
    ? (archiveData?.peopleById.get(story.personId) ?? archiveData?.peopleBySlug.get(story.personId))
    : undefined;
  const privacy = archiveData?.siteConfig.privacy;
  const referenceYear = privacy?.referenceYear ?? new Date().getUTCFullYear();
  const isVerifiedDeceased = Boolean(
    storyPerson &&
      storyPerson.full_name.trim().toLowerCase() !== 'living' &&
      !resolveEffectiveLiving(storyPerson, privacy, referenceYear)
  );
  const archiveTitle = archiveData?.siteConfig.site.title || 'Kinloom';
  const documentaryArtwork = useMemo(
    () =>
      buildSafeMediaSessionArtwork({
        candidateUrl: activeBeat?.media?.asset,
        isLivingSubject: !isVerifiedDeceased,
        baseUrl: archiveData?.baseUrl,
      }),
    [activeBeat?.media?.asset, isVerifiedDeceased, archiveData?.baseUrl]
  );

  useMediaSession({
    active: Boolean(story.audio && activeBeat),
    title: story.title,
    artist: activeBeat ? `Beat ${beatIndex + 1} of ${story.beats.length}: ${activeBeat.title}` : archiveTitle,
    album: archiveTitle,
    artwork: documentaryArtwork,
    playbackState: !story.audio ? 'none' : playing ? 'playing' : 'paused',
    duration: totalDurationMs > 0 ? totalDurationMs / 1000 : undefined,
    position: elapsedMs / 1000,
    playbackRate,
    handlers: {
      play: () => {
        setAudioError(null);
        setPlaying(true);
        if (audioRef.current) {
          try {
            const p = audioRef.current.play();
            if (p && typeof p.catch === 'function') {
              void p.catch(() => {});
            }
          } catch {
            // jsdom does not implement HTMLMediaElement.prototype.play
          }
        }
      },
      pause: () => {
        setPlaying(false);
        if (audioRef.current) {
          try {
            audioRef.current.pause();
          } catch {
            // jsdom does not implement HTMLMediaElement.prototype.pause
          }
        }
      },
      previoustrack: () => {
        selectBeat(beatIndex - 1);
      },
      nexttrack: () => {
        selectBeat(beatIndex + 1);
      },
      seekto: (details) => {
        if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
          seekToTimeMs(details.seekTime * 1000);
        }
      },
    },
  });

  useEffect(() => {
    if (!playing || story.audio || !activeBeat) {
      return undefined;
    }
    const baseDelay = reducedMotion ? Math.max(activeBeat.durationMs, 3000) : activeBeat.durationMs;
    const delay = Math.max(20, Math.round(baseDelay / playbackRate));
    const timer = window.setTimeout(() => {
      if (beatIndex < story.beats.length - 1) {
        selectBeat(beatIndex + 1);
      } else {
        setPlaying(false);
      }
    }, delay);
    return (): void => {
      window.clearTimeout(timer);
    };
  }, [
    playing,
    beatIndex,
    activeBeat,
    story.beats.length,
    story.audio,
    reducedMotion,
    playbackRate,
    selectBeat,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isEditableEventTarget(event.target)) {
        return;
      }
      if (event.key === ' ' || event.code === 'Space') {
        if (event.target instanceof HTMLButtonElement) {
          return;
        }
        event.preventDefault();
        togglePlay();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        selectBeat(beatIndex + 1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        selectBeat(beatIndex - 1);
      } else if (
        singleKeyShortcutsEnabled &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key.toLowerCase() === 'c'
      ) {
        event.preventDefault();
        setCaptionsVisible((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return (): void => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [beatIndex, selectBeat, togglePlay, singleKeyShortcutsEnabled]);

  if (!activeBeat) {
    return null;
  }

  const wordTimestamps = activeBeat.wordTimestamps ?? story.audio?.wordTimestamps;
  const activeWordIdx = resolveHalfOpenWordIndex(wordTimestamps, elapsedMs);
  const progressPct = totalDurationMs > 0 ? Math.min(100, (elapsedMs / totalDurationMs) * 100) : 0;
  const showInteractiveTranscript =
    Boolean(story.audio) ||
    story.beats.some((beat) => (beat.wordTimestamps?.length ?? 0) > 0 || beat.narration.length > 120);

  return (
    <div className={cx(styles, 'doc-stage-wrap')}>
      <section
        aria-label={`Documentary stage: ${activeBeat.title}`}
        className={cx(styles, isPortrait ? 'doc-stage doc-stage-portrait' : 'doc-stage')}
      >
        <div className={cx(styles, 'doc-stage-header')}>
          <span className={cx(styles, 'story-format-badge')}>
            Beat {beatIndex + 1}&nbsp;/&nbsp;{story.beats.length}
          </span>
          <span className={cx(styles, 'story-meta')}>
            {[activeBeat.dateLabel, activeBeat.placeLabel, formatStoryDurationLabel(activeBeat.durationMs)]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>

        <div className={cx(styles, 'doc-stage-body')}>
          {activeBeat.media ? (
            <img
              src={activeBeat.media.asset}
              alt={formatStoryMediaAlt(
                activeBeat.media.alt,
                captionsVisible ? activeBeat.caption : undefined
              )}
              className={cx(styles, 'doc-stage-media')}
            />
          ) : null}
          <h2 className={cx(styles, 'doc-stage-beat-title')}>{activeBeat.title}</h2>
          <p className={cx(styles, 'doc-stage-narration')}>
            {wordTimestamps && wordTimestamps.length > 0
              ? wordTimestamps.map((w, idx) => (
                  <span key={`${w.word}-${w.startMs}`}>
                    <button
                      type="button"
                      data-word-start-ms={w.startMs}
                      aria-label={`Seek to \u201C${w.word}\u201D at ${formatStoryClockMs(w.startMs)}`}
                      onClick={() => seekToTimeMs(w.startMs)}
                      className={cx(
                        styles,
                        idx === activeWordIdx ? 'doc-word-btn doc-word-active' : 'doc-word-btn'
                      )}
                    >
                      {w.word}
                    </button>
                    {idx < wordTimestamps.length - 1 ? ' ' : ''}
                  </span>
                ))
              : activeBeat.narration}
          </p>
          <BeatCitationPills citationIds={activeBeat.citationIds} citationsById={citationsById} />
        </div>

        {captionsVisible ? (
          <div className={cx(styles, 'doc-caption-bar')} role="status" aria-live="polite">
            {activeBeat.caption}
          </div>
        ) : null}
      </section>

      {story.audio ? (
        <audio
          ref={audioRef}
          src={story.audio.asset}
          onTimeUpdate={(e) => {
            const ms = Math.round(e.currentTarget.currentTime * 1000);
            setElapsedMs(ms);
            const nextIdx = resolveDocumentaryBeatAtTime(story, ms);
            if (nextIdx !== beatIndex) {
              setBeatIndex(nextIdx);
              commitIndexToUrl(nextIdx);
            }
          }}
          onCanPlay={() => setAudioError(null)}
          onEnded={() => setPlaying(false)}
          onError={() => {
            setPlaying(false);
            setAudioError('Audio could not be loaded. You can still read or step through beats below.');
          }}
        />
      ) : null}

      {audioError ? (
        <div role="alert" className={cx(styles, 'doc-audio-error')}>
          {audioError}
        </div>
      ) : null}

      <div className={cx(styles, 'doc-controls')} role="toolbar" aria-label="Documentary playback controls">
        {totalDurationMs > 0 && (
          <div className={cx(styles, 'doc-audio-bar-row')}>
            <span className={cx(styles, 'doc-timecode')}>
              {formatStoryClockMs(elapsedMs)}&nbsp;/&nbsp;{formatStoryClockMs(totalDurationMs)}
            </span>
            <AudioScrubBar
              ariaLabel={`Seek timeline for ${story.title}`}
              value={elapsedMs}
              duration={totalDurationMs}
              unit="milliseconds"
              step={100}
              className={cx(styles, 'doc-audio-scrub-wrap')}
              inputClassName={cx(styles, 'doc-audio-scrub-input')}
              track={
                <div className={cx(styles, 'doc-audio-scrub-track')} aria-hidden="true">
                  <div className={cx(styles, 'doc-audio-scrub-fill')} style={{ width: `${progressPct}%` }} />
                </div>
              }
              onSeek={seekToTimeMs}
            />
          </div>
        )}

        <div className={cx(styles, 'doc-transport-row')}>
          <button
            type="button"
            onClick={togglePlay}
            className={cx(styles, 'player-btn player-btn-primary')}
            aria-pressed={playing}
          >
            <StoryPlayPauseIcon playing={playing} />
            <span>{playing ? 'Pause' : 'Play'}</span>
          </button>
          <button
            type="button"
            onClick={() => selectBeat(beatIndex - 1)}
            disabled={beatIndex === 0}
            className={cx(styles, 'player-btn')}
          >
            Previous
          </button>
          <button
            type="button"
            onClick={() => selectBeat(beatIndex + 1)}
            disabled={beatIndex === story.beats.length - 1}
            className={cx(styles, 'player-btn')}
          >
            Next
          </button>
          <button
            type="button"
            onClick={cyclePlaybackRate}
            aria-label={`Playback speed ${playbackRate}×`}
            className={cx(styles, 'player-btn')}
          >
            {playbackRate}×
          </button>
          <div className={cx(styles, 'doc-scrubber')} role="group" aria-label="Beat timeline">
            {story.beats.map((beat, idx) => (
              <button
                key={beat.id}
                type="button"
                onClick={() => selectBeat(idx)}
                aria-label={`Jump to beat ${idx + 1}: ${beat.title}`}
                aria-current={idx === beatIndex ? 'step' : undefined}
                className={cx(
                  styles,
                  idx === beatIndex ? 'doc-scrub-segment doc-scrub-segment-active' : 'doc-scrub-segment'
                )}
              >
                {idx + 1}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setCaptionsVisible((v) => !v)}
            aria-pressed={captionsVisible}
            className={cx(styles, 'player-btn')}
          >
            {captionsVisible ? 'Hide Captions' : 'Show Captions'}
          </button>
        </div>
      </div>

      {showInteractiveTranscript && (
        <section className={cx(styles, 'doc-transcript-panel')} aria-labelledby="story-transcript-heading">
          <div className={cx(styles, 'doc-transcript-header')}>
            <h2 id="story-transcript-heading" className={cx(styles, 'doc-transcript-heading')}>
              {story.audio ? 'Narration Transcript' : 'Story Transcript'}
            </h2>
            <span className={cx(styles, 'doc-transcript-hint')}>Select any cue to jump to that moment</span>
          </div>
          <ol className={cx(styles, 'doc-transcript-list')}>
            {story.beats.map((beat, idx) => {
              const isCurrent = idx === beatIndex;
              return (
                <li key={beat.id}>
                  <button
                    type="button"
                    data-cue-start-ms={beat.startMs}
                    aria-current={isCurrent ? 'step' : undefined}
                    onClick={() => selectBeat(idx)}
                    className={cx(
                      styles,
                      isCurrent
                        ? 'doc-transcript-cue-btn doc-transcript-cue-active'
                        : 'doc-transcript-cue-btn'
                    )}
                  >
                    <span className={cx(styles, 'doc-transcript-cue-time')}>
                      {formatStoryClockMs(beat.startMs)}
                    </span>
                    <span className={cx(styles, 'doc-transcript-cue-text')}>{beat.narration}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
};
