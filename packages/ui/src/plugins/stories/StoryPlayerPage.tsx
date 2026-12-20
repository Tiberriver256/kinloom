import {
  type DocumentaryStory,
  type MapStory,
  resolveEffectiveLiving,
  type ScrollStory,
  type SpecialtyStory,
  type StoryCitation,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArchivalEmptyState, ArchivalModal, ArchivalToast } from '../../components/ArchivalPrimitives.js';
import { AudioScrubBar } from '../../components/AudioScrubBar.js';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { FieldError, RequiredMark } from '../../components/FormValidationPrimitives.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { SharePageButton } from '../../components/SharePageButton.js';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useOptionalArchiveUi } from '../../context/ArchiveUiContext.js';
import { ArchiveDataContext } from '../../context/archiveDataContextCore.js';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { buildSafeMediaSessionArtwork, useMediaSession } from '../../hooks/useMediaSession.js';
import { useManagedTimeout } from '../../hooks/useTransientFlag.js';
import { cx, joinClasses } from '../../lib/cx.js';
import {
  buildFieldAriaProps,
  clearFieldError,
  type FieldErrorMap,
  focusFirstInvalidControl,
  getFirstFieldError,
} from '../../lib/formValidation.js';
import {
  buildStoryIndexSearchParams,
  clampBeatIndex,
  formatStoryClockMs,
  formatStoryDurationLabel,
  formatStoryFormatLabel,
  parseStoryIndexParam,
  projectMapStops,
  resolveDocumentaryBeatAtTime,
  resolveStoryTotalDurationMs,
} from '../../lib/storiesModel.js';
import styles from './Stories.module.css';
import { useStoriesPlugin } from './StoriesContext.js';
import {
  applyStoryEditorDraft,
  clearStoredStoryDraft,
  formatStoryMediaAlt,
  isStoryDraftDirty,
  loadStoredStoryDraft,
  resolveHalfOpenWordIndex,
  STORY_PLAYBACK_RATES,
  type StoryDraftFieldKey,
  type StoryEditorDraft,
  type StoryPlaybackRate,
  saveStoredStoryDraft,
  splitStoryProseParagraphs,
  storyBeatProseFieldKey,
  storyBeatTitleFieldKey,
  storyToEditorDraft,
  validateStoryEditorDraftFields,
} from './storyDraftHelpers.js';

const EMPTY_STORY_FIELD_ERRORS: FieldErrorMap<StoryDraftFieldKey> = {};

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

function isEditableEventTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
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

const StoryReadingProse: React.FC<{ readonly text: string }> = ({ text }) => {
  const keyedParagraphs = useMemo(() => {
    const counts = new Map<string, number>();
    return splitStoryProseParagraphs(text).map((paragraph) => {
      const seen = (counts.get(paragraph) ?? 0) + 1;
      counts.set(paragraph, seen);
      return { id: `${paragraph.slice(0, 32)}-${seen}`, paragraph };
    });
  }, [text]);

  if (keyedParagraphs.length === 0) {
    return null;
  }
  return (
    <div className={cx(styles, 'story-reading-prose')}>
      {keyedParagraphs.map((item) => (
        <p key={item.id} className={cx(styles, 'story-reading-paragraph')}>
          {item.paragraph}
        </p>
      ))}
    </div>
  );
};

const BeatCitationPills: React.FC<{
  readonly citationIds: readonly string[];
  readonly citationsById: ReadonlyMap<string, StoryCitation>;
}> = ({ citationIds, citationsById }) => {
  const resolved = citationIds
    .map((id) => citationsById.get(id))
    .filter((c): c is StoryCitation => c !== undefined);
  if (resolved.length === 0) {
    return null;
  }
  return (
    <div className={cx(styles, 'beat-citation-row')}>
      {resolved.map((c) => (
        <span key={c.id} className={cx(styles, 'beat-citation-pill')}>
          {c.label}
        </span>
      ))}
    </div>
  );
};

const StoryCitationsFooter: React.FC<{ readonly citations: readonly StoryCitation[] }> = ({ citations }) => {
  if (citations.length === 0) {
    return null;
  }
  return (
    <section className={cx(styles, 'citations-panel')} aria-labelledby="story-citations-heading">
      <h2 id="story-citations-heading" className={cx(styles, 'citations-heading')}>
        Sources &amp; Citations
      </h2>
      <ol className={cx(styles, 'citations-list')}>
        {citations.map((c) => (
          <li key={c.id}>
            <strong>{c.label}</strong>
            {c.detail ? ` — ${c.detail}` : ''}
            {c.url ? (
              <>
                {' '}
                <a
                  href={c.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cx(styles, 'citation-link')}
                >
                  View source
                </a>
              </>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
};

function useStoryUrlSync(
  paramName: 'beat' | 'stop',
  totalCount: number,
  onExternalIndexChange: (nextIndex: number) => void
): {
  readonly initialIndex: number;
  readonly commitIndexToUrl: (nextIndex: number) => void;
} {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawParam = searchParams.get(paramName);
  const initialIndexRef = useRef<number>(parseStoryIndexParam(rawParam, totalCount));
  const lastObservedParamRef = useRef<string | null>(rawParam);

  const commitIndexToUrl = useCallback(
    (nextIndex: number): void => {
      const clamped = clampBeatIndex(nextIndex, totalCount);
      const expected = clamped > 0 ? String(clamped + 1) : null;
      lastObservedParamRef.current = expected;
      setSearchParams(
        (prev) => {
          if (prev.get(paramName) === expected) {
            return prev;
          }
          return buildStoryIndexSearchParams(prev, paramName, clamped);
        },
        { replace: true }
      );
    },
    [paramName, totalCount, setSearchParams]
  );

  useEffect(() => {
    if (rawParam === lastObservedParamRef.current) {
      return;
    }
    lastObservedParamRef.current = rawParam;
    onExternalIndexChange(parseStoryIndexParam(rawParam, totalCount));
  }, [rawParam, totalCount, onExternalIndexChange]);

  return {
    initialIndex: initialIndexRef.current,
    commitIndexToUrl,
  };
}

const DocumentaryPlayer: React.FC<{
  readonly story: DocumentaryStory;
  readonly citationsById: ReadonlyMap<string, StoryCitation>;
}> = ({ story, citationsById }) => {
  const archiveData = useContext(ArchiveDataContext);
  const archiveUi = useOptionalArchiveUi();
  const singleKeyShortcutsEnabled = archiveUi?.singleKeyShortcutsEnabled ?? true;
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
        isLivingSubject: isVerifiedDeceased ? false : true,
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
            setAudioError('Audio track could not be loaded for this documentary.');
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
              Interactive Oral History Transcript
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

const ScrollStoryPlayer: React.FC<{
  readonly story: ScrollStory;
  readonly citationsById: ReadonlyMap<string, StoryCitation>;
}> = ({ story, citationsById }) => {
  const beatRefs = useRef<Array<HTMLElement | null>>([]);
  const hasScrolledRef = useRef(false);

  const applyChapterFromUrl = useCallback(
    (nextIndex: number) => {
      const clamped = clampBeatIndex(nextIndex, story.beats.length);
      initialIndexRef.current = clamped;
      setActiveIndex(clamped);
      beatRefs.current[clamped]?.scrollIntoView?.({ block: 'nearest' });
    },
    [story.beats.length]
  );

  const { initialIndex, commitIndexToUrl } = useStoryUrlSync('beat', story.beats.length, applyChapterFromUrl);
  const initialIndexRef = useRef(initialIndex);
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const activeBeat = story.beats[activeIndex] ?? story.beats[0];

  const selectChapter = useCallback(
    (nextIndex: number) => {
      const clamped = clampBeatIndex(nextIndex, story.beats.length);
      setActiveIndex(clamped);
      commitIndexToUrl(clamped);
    },
    [story.beats.length, commitIndexToUrl]
  );

  useEffect(() => {
    if (initialIndexRef.current > 0) {
      beatRefs.current[initialIndexRef.current]?.scrollIntoView?.({ block: 'nearest' });
    }
  }, []);

  useEffect(() => {
    hasScrolledRef.current = false;
    const onScroll = (): void => {
      if (window.scrollY > 12) {
        hasScrolledRef.current = true;
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return (): void => {
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const intersectingIndices: number[] = [];
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const idxAttr = entry.target.getAttribute('data-beat-index');
            const parsed = idxAttr ? Number.parseInt(idxAttr, 10) : Number.NaN;
            if (!Number.isNaN(parsed)) {
              intersectingIndices.push(clampBeatIndex(parsed, story.beats.length));
            }
          }
        }
        if (intersectingIndices.length === 0) {
          return;
        }
        // When multiple chapters are simultaneously visible on initial desktop load (scrollY === 0),
        // preserve a deep-linked chapter or keep the topmost intersecting chapter active.
        if (!hasScrolledRef.current && typeof window !== 'undefined' && window.scrollY <= 12) {
          if (initialIndexRef.current > 0) {
            return;
          }
          if (intersectingIndices.includes(0)) {
            selectChapter(0);
            return;
          }
        }
        selectChapter(intersectingIndices[intersectingIndices.length - 1] ?? 0);
      },
      { threshold: 0.5 }
    );
    for (const el of beatRefs.current) {
      if (el) {
        observer.observe(el);
      }
    }
    return (): void => {
      observer.disconnect();
    };
  }, [story.beats.length, selectChapter]);

  if (!activeBeat) {
    return null;
  }

  return (
    <div className={cx(styles, 'scroll-layout')}>
      <div className={cx(styles, 'scroll-column')}>
        {story.beats.map((beat, idx) => {
          const isActive = idx === activeIndex;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard users activate the Focus button inside the card header
            <article
              key={beat.id}
              ref={(el) => {
                beatRefs.current[idx] = el;
              }}
              data-beat-index={idx}
              aria-current={isActive ? 'step' : undefined}
              onClick={() => selectChapter(idx)}
              className={cx(
                styles,
                isActive ? 'scroll-beat-card scroll-beat-card-active' : 'scroll-beat-card'
              )}
            >
              <div className={cx(styles, 'story-card-top')}>
                <span className={cx(styles, 'story-meta')}>
                  {[`Step ${idx + 1}\u00A0/\u00A0${story.beats.length}`, beat.dateLabel, beat.placeLabel]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    selectChapter(idx);
                  }}
                  onFocus={() => selectChapter(idx)}
                  aria-pressed={isActive}
                  className={joinClasses(cx(styles, 'player-btn scroll-focus-btn'), 'print-hide')}
                >
                  {isActive ? 'Viewing' : 'Focus'}
                </button>
              </div>
              <h2 className={cx(styles, 'doc-stage-beat-title')}>{beat.title}</h2>
              <StoryReadingProse text={beat.body} />
              {beat.pullQuote ? (
                <blockquote className={cx(styles, 'scroll-pullquote')}>{beat.pullQuote}</blockquote>
              ) : null}
              <BeatCitationPills citationIds={beat.citationIds} citationsById={citationsById} />
            </article>
          );
        })}
      </div>

      <aside className={cx(styles, 'scroll-sticky-stage')} aria-label="Synchronized visual stage">
        <span className={cx(styles, 'story-format-badge')}>
          Active Chapter · {activeIndex + 1}&nbsp;/&nbsp;{story.beats.length}
        </span>
        {activeBeat.media ? (
          <img
            src={activeBeat.media.asset}
            alt={formatStoryMediaAlt(activeBeat.media.alt, activeBeat.caption)}
            className={cx(styles, 'doc-stage-media')}
          />
        ) : null}
        <h3 className={cx(styles, 'story-card-title')}>{activeBeat.title}</h3>
        <div className={cx(styles, 'doc-caption-bar')}>{activeBeat.caption}</div>
      </aside>
    </div>
  );
};

const MapJourneyPlayer: React.FC<{
  readonly story: MapStory;
  readonly citationsById: ReadonlyMap<string, StoryCitation>;
}> = ({ story, citationsById }) => {
  const applyStopFromUrl = useCallback(
    (nextIndex: number) => {
      setStopIndex(clampBeatIndex(nextIndex, story.beats.length));
    },
    [story.beats.length]
  );

  const { initialIndex, commitIndexToUrl } = useStoryUrlSync('stop', story.beats.length, applyStopFromUrl);
  const [stopIndex, setStopIndex] = useState(initialIndex);
  const projected = useMemo(() => projectMapStops(story.beats, 640, 360, 56), [story.beats]);
  const activeStop = story.beats[stopIndex] ?? story.beats[0];

  const selectStop = useCallback(
    (nextIndex: number) => {
      const clamped = clampBeatIndex(nextIndex, story.beats.length);
      setStopIndex(clamped);
      commitIndexToUrl(clamped);
    },
    [story.beats.length, commitIndexToUrl]
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isEditableEventTarget(event.target)) {
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        selectStop(stopIndex + 1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        selectStop(stopIndex - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return (): void => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [stopIndex, selectStop]);

  if (!activeStop) {
    return null;
  }

  const pathPoints = projected.map((p) => `${p.x},${p.y}`).join(' ');

  return (
    <div className={cx(styles, 'map-layout')}>
      <div className={cx(styles, 'map-canvas-card')}>
        <svg
          viewBox="0 0 640 360"
          role="group"
          aria-label={`Chronological route map for ${story.title}`}
          className={cx(styles, 'map-svg')}
        >
          {projected.length > 1 ? (
            <polyline points={pathPoints} className={cx(styles, 'map-route-line')} />
          ) : null}
          {projected.map((pt) => {
            const active = pt.index === stopIndex;
            const alignLeftOfPin = pt.x > 320;
            const labelX = alignLeftOfPin ? pt.x - 14 : pt.x + 14;
            const labelY = pt.y < 36 ? pt.y + 18 : pt.y + 4;
            return (
              <g key={pt.stop.id}>
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={active ? 10 : 7}
                  role="button"
                  tabIndex={0}
                  aria-label={`Stop ${pt.index + 1}: ${pt.stop.year} ${pt.stop.placeLabel}`}
                  aria-current={active ? 'step' : undefined}
                  className={cx(styles, active ? 'map-stop-pin map-stop-pin-active' : 'map-stop-pin')}
                  onClick={() => selectStop(pt.index)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      selectStop(pt.index);
                    }
                  }}
                >
                  <title>{`${pt.stop.year}: ${pt.stop.placeLabel}`}</title>
                </circle>
                <text
                  x={labelX}
                  y={labelY}
                  textAnchor={alignLeftOfPin ? 'end' : 'start'}
                  className={cx(styles, active ? 'map-stop-label map-stop-label-active' : 'map-stop-label')}
                >
                  {pt.stop.year} · {pt.stop.placeLabel}
                </text>
              </g>
            );
          })}
        </svg>

        <div className={cx(styles, 'map-stepper')} role="group" aria-label="Chronological stops">
          <button
            type="button"
            disabled={stopIndex === 0}
            onClick={() => selectStop(stopIndex - 1)}
            className={cx(styles, 'player-btn')}
          >
            Previous Stop
          </button>
          {story.beats.map((stop, idx) => (
            <button
              key={stop.id}
              type="button"
              onClick={() => selectStop(idx)}
              aria-current={idx === stopIndex ? 'step' : undefined}
              className={cx(styles, idx === stopIndex ? 'player-btn player-btn-primary' : 'player-btn')}
            >
              {stop.year}
            </button>
          ))}
          <button
            type="button"
            disabled={stopIndex === story.beats.length - 1}
            onClick={() => selectStop(stopIndex + 1)}
            className={cx(styles, 'player-btn')}
          >
            Next Stop
          </button>
        </div>
      </div>

      <article className={cx(styles, 'map-detail-card')} aria-live="polite">
        <span className={cx(styles, 'story-format-badge')}>
          Stop {stopIndex + 1}&nbsp;/&nbsp;{story.beats.length} · {activeStop.date}
        </span>
        <h2 className={cx(styles, 'doc-stage-beat-title')}>{activeStop.title}</h2>
        <span className={cx(styles, 'story-meta')}>
          {activeStop.placeLabel} ({activeStop.coordinates.lat.toFixed(3)},{' '}
          {activeStop.coordinates.lng.toFixed(3)})
        </span>
        {activeStop.media ? (
          <img
            src={activeStop.media.asset}
            alt={formatStoryMediaAlt(activeStop.media.alt, activeStop.caption)}
            className={cx(styles, 'doc-stage-media')}
          />
        ) : null}
        <StoryReadingProse text={activeStop.narrative} />
        <div className={cx(styles, 'doc-caption-bar')}>{activeStop.caption}</div>
        <BeatCitationPills citationIds={activeStop.citationIds} citationsById={citationsById} />
      </article>
    </div>
  );
};

const StoryPrintMedia: React.FC<{
  readonly media?: { readonly asset: string; readonly alt: string } | undefined;
  readonly caption: string;
}> = ({ media, caption }) => {
  const trimmedCaption = caption.trim();
  if (media) {
    return (
      <figure className={cx(styles, 'story-print-figure')}>
        <img
          src={media.asset}
          alt={formatStoryMediaAlt(media.alt, trimmedCaption || undefined)}
          className={cx(styles, 'story-print-media')}
        />
        {trimmedCaption ? (
          <figcaption className={cx(styles, 'story-print-caption')}>{trimmedCaption}</figcaption>
        ) : null}
      </figure>
    );
  }
  if (!trimmedCaption) {
    return null;
  }
  return <p className={cx(styles, 'story-print-caption')}>{trimmedCaption}</p>;
};

const StoryPrintBooklet: React.FC<{
  readonly story: SpecialtyStory;
  readonly citationsById: ReadonlyMap<string, StoryCitation>;
}> = ({ story, citationsById }) => {
  const mapProjected = useMemo(
    () => (story.format === 'map' ? projectMapStops(story.beats, 640, 360, 56) : []),
    [story]
  );

  if (story.format === 'documentary') {
    return (
      <div
        className={cx(styles, 'story-print-booklet')}
        aria-hidden="true"
        data-story-print-booklet="documentary"
      >
        {story.beats.map((beat, idx) => {
          const metaText = [beat.dateLabel, beat.placeLabel, formatStoryDurationLabel(beat.durationMs)]
            .filter(Boolean)
            .join(' · ');
          return (
            <article key={beat.id} className={cx(styles, 'story-print-beat')}>
              <div className={cx(styles, 'story-print-beat-header')}>
                <span className={cx(styles, 'story-format-badge')}>
                  Beat {idx + 1}&nbsp;/&nbsp;{story.beats.length}
                </span>
                {metaText ? <span className={cx(styles, 'story-meta')}>{metaText}</span> : null}
              </div>
              <h2 className={cx(styles, 'story-print-beat-title')}>{beat.title}</h2>
              <StoryPrintMedia media={beat.media} caption={beat.caption} />
              <StoryReadingProse text={beat.narration} />
              <BeatCitationPills citationIds={beat.citationIds} citationsById={citationsById} />
            </article>
          );
        })}
      </div>
    );
  }

  if (story.format === 'scroll') {
    return (
      <div className={cx(styles, 'story-print-booklet')} aria-hidden="true" data-story-print-booklet="scroll">
        {story.beats.map((beat, idx) => {
          const metaText = [beat.dateLabel, beat.placeLabel].filter(Boolean).join(' · ');
          return (
            <article key={beat.id} className={cx(styles, 'story-print-beat')}>
              <div className={cx(styles, 'story-print-beat-header')}>
                <span className={cx(styles, 'story-format-badge')}>
                  Chapter {idx + 1}&nbsp;/&nbsp;{story.beats.length}
                </span>
                {metaText ? <span className={cx(styles, 'story-meta')}>{metaText}</span> : null}
              </div>
              <h2 className={cx(styles, 'story-print-beat-title')}>{beat.title}</h2>
              <StoryPrintMedia media={beat.media} caption={beat.caption} />
              <StoryReadingProse text={beat.body} />
              {beat.pullQuote ? (
                <blockquote className={cx(styles, 'scroll-pullquote')}>{beat.pullQuote}</blockquote>
              ) : null}
              <BeatCitationPills citationIds={beat.citationIds} citationsById={citationsById} />
            </article>
          );
        })}
      </div>
    );
  }

  const pathPoints = mapProjected.map((p) => `${p.x},${p.y}`).join(' ');

  return (
    <div className={cx(styles, 'story-print-booklet')} aria-hidden="true" data-story-print-booklet="map">
      <figure className={cx(styles, 'story-print-map-figure')}>
        <svg
          viewBox="0 0 640 360"
          role="img"
          aria-label={`Chronological route map for ${story.title}`}
          className={cx(styles, 'map-svg')}
        >
          {mapProjected.length > 1 ? (
            <polyline points={pathPoints} className={cx(styles, 'map-route-line')} />
          ) : null}
          {mapProjected.map((pt) => {
            const alignLeftOfPin = pt.x > 320;
            const labelX = alignLeftOfPin ? pt.x - 14 : pt.x + 14;
            const labelY = pt.y < 36 ? pt.y + 18 : pt.y + 4;
            return (
              <g key={pt.stop.id}>
                <circle cx={pt.x} cy={pt.y} r={7} className={cx(styles, 'map-stop-pin')} />
                <text
                  x={labelX}
                  y={labelY}
                  textAnchor={alignLeftOfPin ? 'end' : 'start'}
                  className={cx(styles, 'map-stop-label')}
                >
                  {pt.stop.year} · {pt.stop.placeLabel}
                </text>
              </g>
            );
          })}
        </svg>
      </figure>

      {story.beats.map((stop, idx) => (
        <article key={stop.id} className={cx(styles, 'story-print-beat')}>
          <div className={cx(styles, 'story-print-beat-header')}>
            <span className={cx(styles, 'story-format-badge')}>
              Stop {idx + 1}&nbsp;/&nbsp;{story.beats.length} · {stop.date}
            </span>
            <span className={cx(styles, 'story-meta')}>
              {stop.placeLabel} ({stop.coordinates.lat.toFixed(3)}, {stop.coordinates.lng.toFixed(3)})
            </span>
          </div>
          <h2 className={cx(styles, 'story-print-beat-title')}>{stop.title}</h2>
          <StoryPrintMedia media={stop.media} caption={stop.caption} />
          <StoryReadingProse text={stop.narrative} />
          <BeatCitationPills citationIds={stop.citationIds} citationsById={citationsById} />
        </article>
      ))}
    </div>
  );
};

const StoryDraftEditorPanel: React.FC<{
  readonly formRef: React.RefObject<HTMLFormElement | null>;
  readonly storyFormat: SpecialtyStory['format'];
  readonly draft: StoryEditorDraft;
  readonly isDirty: boolean;
  readonly hasSavedLocalDraft: boolean;
  readonly validationError: string | null;
  readonly fieldErrors: FieldErrorMap<StoryDraftFieldKey>;
  readonly onChangeDraft: (next: StoryEditorDraft, clearedKey?: StoryDraftFieldKey) => void;
  readonly onSaveDraft: () => void;
  readonly onResetToPublished: () => void;
  readonly onRequestCancel: () => void;
}> = ({
  formRef,
  storyFormat,
  draft,
  isDirty,
  hasSavedLocalDraft,
  validationError,
  fieldErrors,
  onChangeDraft,
  onSaveDraft,
  onResetToPublished,
  onRequestCancel,
}) => {
  const titleId = useId();
  const summaryId = useId();
  const beatPrefix = useId();

  return (
    <form
      ref={formRef}
      noValidate
      className={cx(styles, 'story-editor-form')}
      aria-label="Story draft editor"
      onSubmit={(event) => {
        event.preventDefault();
        onSaveDraft();
      }}
    >
      <fieldset className={cx(styles, 'story-editor-fieldset')}>
        <legend className={cx(styles, 'story-editor-legend')}>Editorial Story Metadata</legend>

        <div className={cx(styles, 'story-editor-field')}>
          <label htmlFor={titleId} className={cx(styles, 'story-editor-label')}>
            Story Title <RequiredMark />
          </label>
          <input
            id={titleId}
            name="story_title"
            type="text"
            required
            maxLength={160}
            value={draft.title}
            className={cx(styles, 'story-editor-input')}
            {...buildFieldAriaProps({
              errorId: `${titleId}-error`,
              hasError: Boolean(fieldErrors.title),
            })}
            onChange={(e) => {
              onChangeDraft({ ...draft, title: e.target.value }, 'title');
            }}
            onBlur={() => {
              const trimmed = draft.title.trim();
              if (trimmed !== draft.title) {
                onChangeDraft({ ...draft, title: trimmed });
              }
            }}
          />
          <FieldError id={`${titleId}-error`} message={fieldErrors.title} />
        </div>

        <div className={cx(styles, 'story-editor-field')}>
          <label htmlFor={summaryId} className={cx(styles, 'story-editor-label')}>
            Editorial Summary <RequiredMark />
          </label>
          <textarea
            id={summaryId}
            name="story_summary"
            required
            rows={2}
            maxLength={400}
            value={draft.summary}
            className={cx(styles, 'story-editor-textarea')}
            {...buildFieldAriaProps({
              errorId: `${summaryId}-error`,
              hasError: Boolean(fieldErrors.summary),
            })}
            onChange={(e) => {
              onChangeDraft({ ...draft, summary: e.target.value }, 'summary');
            }}
          />
          <FieldError id={`${summaryId}-error`} message={fieldErrors.summary} />
        </div>
      </fieldset>

      <fieldset className={cx(styles, 'story-editor-fieldset')}>
        <legend className={cx(styles, 'story-editor-legend')}>
          {storyFormat === 'map' ? 'Journey Stops' : 'Chapters & Narration'}
        </legend>

        {draft.beats.map((beat, idx) => {
          const titleKey = storyBeatTitleFieldKey(idx);
          const proseKey = storyBeatProseFieldKey(idx);
          const beatTitleError = fieldErrors[titleKey];
          const beatProseError = fieldErrors[proseKey];
          const beatTitleErrorId = `${beatPrefix}-${idx}-title-error`;
          const beatProseErrorId = `${beatPrefix}-${idx}-prose-error`;

          return (
            <div key={beat.id} className={cx(styles, 'story-editor-beat-card')}>
              <h3 className={cx(styles, 'story-editor-beat-heading')}>
                {storyFormat === 'map' ? `Stop ${idx + 1}` : `Chapter ${idx + 1}`}
              </h3>

              <div className={cx(styles, 'story-editor-field')}>
                <label htmlFor={`${beatPrefix}-${idx}-title`} className={cx(styles, 'story-editor-label')}>
                  Heading <RequiredMark />
                </label>
                <input
                  id={`${beatPrefix}-${idx}-title`}
                  type="text"
                  required
                  maxLength={140}
                  value={beat.title}
                  className={cx(styles, 'story-editor-input')}
                  {...buildFieldAriaProps({
                    errorId: beatTitleErrorId,
                    hasError: Boolean(beatTitleError),
                  })}
                  onChange={(e) => {
                    const nextBeats = draft.beats.map((item, i) =>
                      i === idx ? { ...item, title: e.target.value } : item
                    );
                    onChangeDraft({ ...draft, beats: nextBeats }, titleKey);
                  }}
                />
                <FieldError id={beatTitleErrorId} message={beatTitleError} />
              </div>

              <div className={cx(styles, 'story-editor-field')}>
                <label htmlFor={`${beatPrefix}-${idx}-prose`} className={cx(styles, 'story-editor-label')}>
                  Narrative Prose (Blank Line Separates Paragraphs) <RequiredMark />
                </label>
                <textarea
                  id={`${beatPrefix}-${idx}-prose`}
                  required
                  rows={4}
                  value={beat.prose}
                  className={cx(styles, 'story-editor-textarea')}
                  {...buildFieldAriaProps({
                    errorId: beatProseErrorId,
                    hasError: Boolean(beatProseError),
                  })}
                  onChange={(e) => {
                    const nextBeats = draft.beats.map((item, i) =>
                      i === idx ? { ...item, prose: e.target.value } : item
                    );
                    onChangeDraft({ ...draft, beats: nextBeats }, proseKey);
                  }}
                />
                <FieldError id={beatProseErrorId} message={beatProseError} />
              </div>

              {storyFormat === 'scroll' && (
                <div className={cx(styles, 'story-editor-field')}>
                  <label htmlFor={`${beatPrefix}-${idx}-quote`} className={cx(styles, 'story-editor-label')}>
                    Pull Quote (Optional)
                  </label>
                  <input
                    id={`${beatPrefix}-${idx}-quote`}
                    type="text"
                    maxLength={240}
                    value={beat.pullQuote}
                    className={cx(styles, 'story-editor-input')}
                    onChange={(e) => {
                      const nextBeats = draft.beats.map((item, i) =>
                        i === idx ? { ...item, pullQuote: e.target.value } : item
                      );
                      onChangeDraft({ ...draft, beats: nextBeats });
                    }}
                  />
                </div>
              )}

              <div className={cx(styles, 'story-editor-field')}>
                <label htmlFor={`${beatPrefix}-${idx}-caption`} className={cx(styles, 'story-editor-label')}>
                  Stage Caption
                </label>
                <input
                  id={`${beatPrefix}-${idx}-caption`}
                  type="text"
                  maxLength={280}
                  value={beat.caption}
                  className={cx(styles, 'story-editor-input')}
                  onChange={(e) => {
                    const nextBeats = draft.beats.map((item, i) =>
                      i === idx ? { ...item, caption: e.target.value } : item
                    );
                    onChangeDraft({ ...draft, beats: nextBeats });
                  }}
                />
              </div>
            </div>
          );
        })}
      </fieldset>

      {validationError && (
        <p role="alert" className={cx(styles, 'story-editor-error')}>
          {validationError}
        </p>
      )}

      <div className={cx(styles, 'story-editor-actions')}>
        <button type="submit" className={cx(styles, 'player-btn player-btn-primary')}>
          Save Draft Preview
        </button>
        <button type="button" onClick={onRequestCancel} className={cx(styles, 'player-btn')}>
          Cancel
        </button>
        {hasSavedLocalDraft && (
          <button
            type="button"
            onClick={onResetToPublished}
            className={cx(styles, 'player-btn player-btn-danger')}
          >
            Reset to Published
          </button>
        )}
        {isDirty && <span className={cx(styles, 'story-editor-dirty-note')}>Unsaved edits</span>}
      </div>
    </form>
  );
};

export const StoryPlayerPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { siteConfig } = useArchiveData();
  const { client, basePath } = useStoriesPlugin();
  const [publishedStory, setPublishedStory] = useState<SpecialtyStory | null>(null);
  const [story, setStory] = useState<SpecialtyStory | null>(null);
  const [loading, setLoading] = useState(true);

  const storyPageTitle = story?.title ?? (!loading ? 'Story Not Found' : undefined);
  useDocumentTitle(storyPageTitle, {
    siteTitle: siteConfig.site.title,
    enabled: !loading && Boolean(storyPageTitle),
  });

  const [editing, setEditing] = useState(false);
  const [draftBaseline, setDraftBaseline] = useState<StoryEditorDraft | null>(null);
  const [draft, setDraft] = useState<StoryEditorDraft | null>(null);
  const [hasSavedLocalDraft, setHasSavedLocalDraft] = useState(false);
  const [draftValidationError, setDraftValidationError] = useState<string | null>(null);
  const [draftFieldErrors, setDraftFieldErrors] =
    useState<FieldErrorMap<StoryDraftFieldKey>>(EMPTY_STORY_FIELD_ERRORS);
  const [draftToast, setDraftToast] = useState<string | null>(null);
  const [leaveTarget, setLeaveTarget] = useState<'index' | 'close_editor' | null>(null);
  const editorFormRef = useRef<HTMLFormElement | null>(null);
  const invalidFocusTimer = useManagedTimeout();

  useEffect(() => {
    setEditing(false);
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setDraftToast(null);
    setLeaveTarget(null);
    if (!slug) {
      setPublishedStory(null);
      setStory(null);
      setDraftBaseline(null);
      setDraft(null);
      setHasSavedLocalDraft(false);
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    void client
      .getStory(slug, { signal: controller.signal })
      .then((res) => {
        if (cancelled) {
          return;
        }
        setPublishedStory(res);
        if (res) {
          const stored = loadStoredStoryDraft(slug);
          if (stored) {
            const hydrated = applyStoryEditorDraft(res, stored);
            setStory(hydrated);
            setDraftBaseline(stored);
            setDraft(stored);
            setHasSavedLocalDraft(true);
          } else {
            const initial = storyToEditorDraft(res);
            setStory(res);
            setDraftBaseline(initial);
            setDraft(initial);
            setHasSavedLocalDraft(false);
          }
        } else {
          setStory(null);
          setDraftBaseline(null);
          setDraft(null);
          setHasSavedLocalDraft(false);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setPublishedStory(null);
          setStory(null);
          setDraftBaseline(null);
          setDraft(null);
          setHasSavedLocalDraft(false);
          setLoading(false);
        }
      });
    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [client, slug]);

  const editorDirty = useMemo(
    () => Boolean(editing && draft && draftBaseline && isStoryDraftDirty(draft, draftBaseline)),
    [editing, draft, draftBaseline]
  );

  useEffect(() => {
    if (!editorDirty || typeof window === 'undefined') {
      return undefined;
    }
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return (): void => {
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [editorDirty]);

  const citationsById = useMemo(() => {
    const map = new Map<string, StoryCitation>();
    if (story) {
      for (const c of story.citations) {
        map.set(c.id, c);
      }
    }
    return map;
  }, [story]);

  const handleOpenEditor = (): void => {
    if (!story) return;
    const base = storyToEditorDraft(story);
    setDraftBaseline(base);
    setDraft(base);
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setEditing(true);
  };

  const handleSaveDraft = (): void => {
    if (!story || !publishedStory || !draft || !slug) {
      return;
    }
    const fieldErrors = validateStoryEditorDraftFields(draft);
    const firstError = getFirstFieldError(fieldErrors);
    if (firstError) {
      setDraftFieldErrors(fieldErrors);
      setDraftValidationError(firstError);
      invalidFocusTimer.schedule(() => {
        focusFirstInvalidControl(editorFormRef.current);
      }, 0);
      return;
    }
    const updatedStory = applyStoryEditorDraft(publishedStory, draft);
    const normalizedDraft = storyToEditorDraft(updatedStory);
    saveStoredStoryDraft(slug, normalizedDraft);
    setStory(updatedStory);
    setDraftBaseline(normalizedDraft);
    setDraft(normalizedDraft);
    setHasSavedLocalDraft(true);
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setEditing(false);
    setDraftToast('Story draft saved locally for preview.');
  };

  const handleResetToPublished = (): void => {
    if (!publishedStory || !slug) {
      return;
    }
    clearStoredStoryDraft(slug);
    const cleanDraft = storyToEditorDraft(publishedStory);
    setStory(publishedStory);
    setDraftBaseline(cleanDraft);
    setDraft(cleanDraft);
    setHasSavedLocalDraft(false);
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setEditing(false);
    setDraftToast('Restored published story.');
  };

  const handleRequestCloseEditor = (): void => {
    if (editorDirty) {
      setLeaveTarget('close_editor');
      return;
    }
    if (draftBaseline) {
      setDraft(draftBaseline);
    }
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setEditing(false);
  };

  const handleConfirmDiscard = (): void => {
    const target = leaveTarget;
    setLeaveTarget(null);
    if (draftBaseline) {
      setDraft(draftBaseline);
    }
    setDraftValidationError(null);
    setDraftFieldErrors(EMPTY_STORY_FIELD_ERRORS);
    setEditing(false);
    if (target === 'index') {
      void navigate(basePath);
    }
  };

  const handlePrint = (): void => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  return (
    <div>
      <ExplorerTopBar />
      <main id="main-content" tabIndex={-1} className={cx(styles, 'player-shell')}>
        <div className={cx(styles, 'player-topbar')}>
          <Link
            to={basePath}
            className={cx(styles, 'player-back-link')}
            onClick={(event) => {
              if (editorDirty) {
                event.preventDefault();
                setLeaveTarget('index');
              }
            }}
          >
            ← All Family Stories
          </Link>
          {story ? (
            <div className={cx(styles, 'player-topbar-actions')}>
              {hasSavedLocalDraft && <span className={cx(styles, 'story-draft-badge')}>Draft</span>}
              <span className={cx(styles, 'story-format-badge')}>{formatStoryFormatLabel(story.format)}</span>
              <SharePageButton
                pageTitle={story.title}
                className={joinClasses(cx(styles, 'player-btn'), 'print-hide')}
              />
              <button
                type="button"
                className={joinClasses(cx(styles, 'player-btn'), 'print-hide')}
                onClick={handlePrint}
              >
                Print Story
              </button>
              <button
                type="button"
                className={cx(styles, 'player-btn')}
                aria-expanded={editing}
                onClick={() => {
                  if (editing) {
                    handleRequestCloseEditor();
                  } else {
                    handleOpenEditor();
                  }
                }}
              >
                {editing ? 'Close Editor' : 'Edit Story'}
              </button>
            </div>
          ) : null}
        </div>

        {draftToast && (
          <ArchivalToast
            tone="success"
            message={draftToast}
            className="print-hide"
            onDismiss={() => {
              setDraftToast(null);
            }}
          />
        )}

        {loading ? (
          <p className={cx(styles, 'player-summary')}>Loading story…</p>
        ) : !story ? (
          <ArchivalEmptyState
            title="Story not found"
            description="We could not find this story in the archive."
          />
        ) : (
          <>
            <header className={cx(styles, 'player-header')}>
              <h1 className={cx(styles, 'player-title')}>{story.title}</h1>
              <p className={cx(styles, 'player-summary')}>{story.summary}</p>
            </header>

            {editing && draft ? (
              <StoryDraftEditorPanel
                formRef={editorFormRef}
                storyFormat={story.format}
                draft={draft}
                isDirty={editorDirty}
                hasSavedLocalDraft={hasSavedLocalDraft}
                validationError={draftValidationError}
                fieldErrors={draftFieldErrors}
                onChangeDraft={(next, clearedKey) => {
                  setDraft(next);
                  if (clearedKey) {
                    setDraftFieldErrors((prev) => clearFieldError(prev, clearedKey));
                  }
                  if (draftValidationError) {
                    setDraftValidationError(null);
                  }
                }}
                onSaveDraft={handleSaveDraft}
                onResetToPublished={handleResetToPublished}
                onRequestCancel={handleRequestCloseEditor}
              />
            ) : null}

            {story.format === 'documentary' ? (
              <DocumentaryPlayer key={story.id} story={story} citationsById={citationsById} />
            ) : story.format === 'scroll' ? (
              <ScrollStoryPlayer key={story.id} story={story} citationsById={citationsById} />
            ) : (
              <MapJourneyPlayer key={story.id} story={story} citationsById={citationsById} />
            )}

            <StoryPrintBooklet story={story} citationsById={citationsById} />

            <StoryCitationsFooter citations={story.citations} />
          </>
        )}

        <ArchivalModal
          open={leaveTarget !== null}
          title="Discard unsaved changes?"
          onClose={() => {
            setLeaveTarget(null);
          }}
        >
          <p className={cx(styles, 'player-summary')}>
            You have unsaved edits to this story draft. Leaving now will discard them.
          </p>
          <div className={cx(styles, 'story-editor-actions story-modal-actions')}>
            <button
              type="button"
              className={cx(styles, 'player-btn player-btn-danger')}
              onClick={handleConfirmDiscard}
            >
              Discard Changes
            </button>
            <button
              type="button"
              className={cx(styles, 'player-btn')}
              onClick={() => {
                setLeaveTarget(null);
              }}
            >
              Keep Editing
            </button>
          </div>
        </ArchivalModal>
      </main>
      <KinloomFooter />
    </div>
  );
};
