import type React from 'react';
import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { cx, joinClasses } from '../../lib/cx.js';
import { formatDurationSeconds } from '../../lib/formatDuration.js';
import {
  buildNarrativeAudioDownload,
  type NarrativeAudioDownloadDescriptor,
} from '../../lib/narrativeAudioDownload.js';
import audioPluginStyles from '../narrativeAudioPlugin.module.css';
import {
  type ActiveNarrativeAudioTrack,
  type NarrativeAudioContextValue,
  type NarrativeAudioLabels,
  resolveNarrativeAudioLabels,
} from './audioContext.js';
import localStyles from './NarrativeAudio.module.css';

/**
 * Optically centered Play / Pause SVG icon:
 * - Play polygon (`points="5,2.8 14,8 5,13.2"` in `0 0 16 16`) shifts +1.5 units (+16.67% of width 9)
 *   rightward from its rectangular bounding box (`3.5..12.5`) so its centroid `(8, 8)` sits dead-center.
 * - Pause bars (`x=4.25` and `x=9.25`, width `2.5`) sit geometrically centered at `8.0`.
 */
export const TransportPlayPauseIcon: React.FC<{ readonly playing: boolean }> = ({ playing }) => (
  <svg
    className={cx(audioPluginStyles, 'narrative-audio-transport-icon')}
    width="15"
    height="15"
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

export const DownloadIcon: React.FC = () => (
  <svg
    className={cx(audioPluginStyles, 'narrative-audio-download-icon')}
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M8 2.5v7.5" />
    <path d="M4.75 7.25 8 10.5l3.25-3.25" />
    <path d="M2.75 13h10.5" />
  </svg>
);

export const PodcastSubscribeIcon: React.FC = () => (
  <svg
    className={cx(audioPluginStyles, 'narrative-audio-download-icon')}
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" />
    <path d="M5.1 10.9a4.1 4.1 0 0 1 0-5.8M10.9 5.1a4.1 4.1 0 0 1 0 5.8" />
    <path d="M2.9 13.1a7.2 7.2 0 0 1 0-10.2M13.1 2.9a7.2 7.2 0 0 1 0 10.2" />
  </svg>
);

export function computeScrubSecondsFromPointer(
  element: HTMLElement,
  clientX: number,
  totalSec: number
): number | null {
  if (totalSec <= 0) {
    return null;
  }
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0) {
    return null;
  }
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  return Math.round(ratio * totalSec);
}

function releaseActivePointer(
  pointerIdRef: React.MutableRefObject<number | null>,
  event: React.PointerEvent<HTMLElement>
): void {
  if (pointerIdRef.current !== event.pointerId) {
    return;
  }
  pointerIdRef.current = null;
  if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
    event.currentTarget.releasePointerCapture(event.pointerId);
  }
}

export function useScrubPointerHandlers(
  totalSec: number,
  onSeek: (targetSec: number) => void
): {
  readonly onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => void;
  readonly onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => void;
} {
  const activePointerIdRef = useRef<number | null>(null);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (totalSec <= 0 || (event.pointerType === 'mouse' && event.button !== 0)) {
      return;
    }
    activePointerIdRef.current = event.pointerId;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const targetSec = computeScrubSecondsFromPointer(event.currentTarget, event.clientX, totalSec);
    if (targetSec !== null) {
      onSeek(targetSec);
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (activePointerIdRef.current !== event.pointerId) {
      return;
    }
    const targetSec = computeScrubSecondsFromPointer(event.currentTarget, event.clientX, totalSec);
    if (targetSec !== null) {
      onSeek(targetSec);
    }
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    releaseActivePointer(activePointerIdRef, event);
  };

  const onPointerCancel = (event: React.PointerEvent<HTMLDivElement>): void => {
    releaseActivePointer(activePointerIdRef, event);
  };

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel };
}

export interface MarginTrackMetrics {
  readonly isPlayingThis: boolean;
  readonly trackError: string | null;
  readonly labels: NarrativeAudioLabels;
  readonly currentSec: number;
  readonly totalSec: number;
  readonly notesStart: number | null;
  readonly inNotes: boolean;
  readonly pct: number;
  readonly splitPct: number;
  readonly timeDisplay: string;
  readonly notesStartLabel: string | null;
  readonly download: NarrativeAudioDownloadDescriptor;
}

export function computeMarginTrackMetrics(
  audio: NarrativeAudioContextValue,
  track: ActiveNarrativeAudioTrack
): MarginTrackMetrics {
  const isThisTrack = audio.activeTrack?.narrativeId === track.narrativeId;
  const isPlayingThis = isThisTrack && audio.isPlaying;
  const trackError = isThisTrack ? audio.playbackError : null;
  const labels = resolveNarrativeAudioLabels(track);
  const currentSec = isThisTrack ? audio.currentTime : 0;
  const totalSec = (isThisTrack ? audio.duration : track.duration) ?? 0;
  const notesStart = track.editorNotesStart;
  const inNotes = notesStart !== null && currentSec >= notesStart;
  const pct = totalSec > 0 ? Math.min(100, (currentSec / totalSec) * 100) : 0;
  const splitPct = notesStart !== null && totalSec > 0 ? Math.min(100, (notesStart / totalSec) * 100) : 100;
  const currentLabel = formatDurationSeconds(currentSec) ?? '0:00';
  const totalLabel = totalSec > 0 ? formatDurationSeconds(totalSec) : null;
  const timeDisplay = totalLabel ? `${currentLabel}\u00A0/\u00A0${totalLabel}` : currentLabel;
  const notesStartLabel = notesStart !== null ? formatDurationSeconds(notesStart) : null;
  const download = buildNarrativeAudioDownload(track);

  return {
    isPlayingThis,
    trackError,
    labels,
    currentSec,
    totalSec,
    notesStart,
    inNotes,
    pct,
    splitPct,
    timeDisplay,
    notesStartLabel,
    download,
  };
}

export interface DockTrackMetrics {
  readonly activeTrack: ActiveNarrativeAudioTrack;
  readonly isPlaying: boolean;
  readonly playbackError: string | null;
  readonly currentTime: number;
  readonly duration: number;
  readonly playbackRate: number;
  readonly labels: NarrativeAudioLabels;
  readonly notesStart: number | null;
  readonly inNotes: boolean;
  readonly pct: number;
  readonly timeDisplay: string;
  readonly download: NarrativeAudioDownloadDescriptor;
}

export function computeDockTrackMetrics(
  audio: NarrativeAudioContextValue,
  activeTrack: ActiveNarrativeAudioTrack
): DockTrackMetrics {
  const { isPlaying, playbackError, currentTime, duration, playbackRate } = audio;
  const labels = resolveNarrativeAudioLabels(activeTrack);
  const notesStart = activeTrack.editorNotesStart;
  const inNotes = notesStart !== null && currentTime >= notesStart;
  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const currentLabel = formatDurationSeconds(currentTime) ?? '0:00';
  const totalLabel = duration > 0 ? formatDurationSeconds(duration) : null;
  const timeDisplay = totalLabel ? `${currentLabel}\u00A0/\u00A0${totalLabel}` : currentLabel;
  const download = buildNarrativeAudioDownload(activeTrack);

  return {
    activeTrack,
    isPlaying,
    playbackError,
    currentTime,
    duration,
    playbackRate,
    labels,
    notesStart,
    inNotes,
    pct,
    timeDisplay,
    download,
  };
}

interface MarginScrubBarProps {
  readonly trackTitle: string;
  readonly currentSec: number;
  readonly totalSec: number;
  readonly notesStart: number | null;
  readonly pct: number;
  readonly splitPct: number;
  readonly onSeek: (targetSec: number) => void;
}

export const MarginScrubBar: React.FC<MarginScrubBarProps> = ({
  trackTitle,
  currentSec,
  totalSec,
  notesStart,
  pct,
  splitPct,
  onSeek,
}) => {
  const pointerHandlers = useScrubPointerHandlers(totalSec, onSeek);
  const hasNotesSegment = notesStart !== null && splitPct < 100;
  const maxVal = totalSec > 0 ? totalSec : 100;

  return (
    <div
      className={cx(
        audioPluginStyles,
        totalSec <= 0 ? 'narrative-audio-scrub-wrap is-disabled' : 'narrative-audio-scrub-wrap'
      )}
      {...pointerHandlers}
    >
      <div className={cx(audioPluginStyles, 'narrative-audio-scrub-track')} aria-hidden="true">
        <div
          className={cx(audioPluginStyles, 'narrative-audio-scrub-bg-story')}
          style={{ width: `${splitPct}%` }}
        />
        {hasNotesSegment && (
          <div
            className={joinClasses(
              cx(audioPluginStyles, 'narrative-audio-scrub-bg-notes'),
              cx(localStyles, 'scrub-notes-segment')
            )}
            style={{ left: `${splitPct}%`, width: `${100 - splitPct}%` }}
          />
        )}
        <div
          className={cx(audioPluginStyles, 'narrative-audio-scrub-fill-story')}
          style={{ width: `${Math.min(pct, splitPct)}%` }}
        />
        {notesStart !== null && pct > splitPct && (
          <div
            className={cx(audioPluginStyles, 'narrative-audio-scrub-fill-notes')}
            style={{ left: `${splitPct}%`, width: `${pct - splitPct}%` }}
          />
        )}
        {hasNotesSegment && (
          <div
            className={cx(audioPluginStyles, 'narrative-audio-scrub-divider')}
            style={{ left: `${splitPct}%` }}
          />
        )}
      </div>
      <input
        type="range"
        min={0}
        max={maxVal}
        step={1}
        value={Math.min(currentSec, maxVal)}
        disabled={totalSec <= 0}
        className={cx(audioPluginStyles, 'narrative-audio-scrub-input')}
        aria-label={`Seek position for ${trackTitle}`}
        onChange={(event) => {
          onSeek(Number(event.target.value));
        }}
      />
    </div>
  );
};

interface MarginBarControlsProps {
  readonly trackTitle: string;
  readonly playbackRate: number;
  readonly notesStart: number | null;
  readonly notesStartLabel: string | null;
  readonly inNotes: boolean;
  readonly returnLabel: string;
  readonly download: NarrativeAudioDownloadDescriptor;
  readonly onCycleSpeed: () => void;
  readonly onJumpNotes: (targetSec: number) => void;
  readonly onOpenPodcast?: (() => void) | undefined;
}

export const MarginBarControls: React.FC<MarginBarControlsProps> = ({
  trackTitle,
  playbackRate,
  notesStart,
  notesStartLabel,
  inNotes,
  returnLabel,
  download,
  onCycleSpeed,
  onJumpNotes,
  onOpenPodcast,
}) => (
  <div className={cx(audioPluginStyles, 'narrative-audio-bar-controls')}>
    <button
      type="button"
      className={joinClasses(
        cx(audioPluginStyles, 'narrative-audio-pill'),
        cx(localStyles, 'pill-control tactile-btn')
      )}
      onClick={onCycleSpeed}
      aria-label={`Playback speed ${playbackRate}×`}
    >
      {playbackRate}×
    </button>

    {notesStart !== null && notesStartLabel && (
      <button
        type="button"
        className={joinClasses(
          cx(
            audioPluginStyles,
            `narrative-audio-pill narrative-audio-jump-btn ${inNotes ? 'is-return' : 'is-notes'}`
          ),
          cx(localStyles, 'pill-control tactile-btn')
        )}
        onClick={() => {
          onJumpNotes(inNotes ? 0 : notesStart);
        }}
      >
        {inNotes ? (
          returnLabel
        ) : (
          <span>
            ↪ <span className={cx(audioPluginStyles, 'narrative-audio-label-full')}>Editor's </span>
            <span className={cx(audioPluginStyles, 'narrative-audio-notes-word')}>notes</span>{' '}
            {notesStartLabel}
          </span>
        )}
      </button>
    )}

    {download.href && (
      <a
        href={download.href}
        download={download.filename}
        className={joinClasses(
          cx(audioPluginStyles, 'narrative-audio-pill narrative-audio-download-btn'),
          cx(localStyles, 'pill-control tactile-btn')
        )}
        data-testid="narrative-audio-download-link"
        aria-label={`Download ${download.formatLabel} for ${trackTitle}`}
      >
        <DownloadIcon />
        <span>
          <span className={cx(audioPluginStyles, 'narrative-audio-label-full')}>Download </span>
          {download.formatLabel}
        </span>
      </a>
    )}

    {onOpenPodcast && (
      <button
        type="button"
        className={joinClasses(
          cx(audioPluginStyles, 'narrative-audio-pill narrative-audio-download-btn'),
          cx(localStyles, 'pill-control tactile-btn')
        )}
        data-testid="narrative-audio-podcast-btn"
        aria-label="Subscribe to family podcast"
        onClick={onOpenPodcast}
      >
        <PodcastSubscribeIcon />
        <span>Podcast</span>
      </button>
    )}
  </div>
);

interface DockProgressScrubBarProps {
  readonly trackTitle: string;
  readonly currentTime: number;
  readonly duration: number;
  readonly pct: number;
  readonly inNotes: boolean;
  readonly onSeek: (targetSec: number) => void;
}

export const DockProgressScrubBar: React.FC<DockProgressScrubBarProps> = ({
  trackTitle,
  currentTime,
  duration,
  pct,
  inNotes,
  onSeek,
}) => {
  const pointerHandlers = useScrubPointerHandlers(duration, onSeek);
  const maxVal = duration > 0 ? duration : 100;

  return (
    <div
      className={joinClasses(
        cx(audioPluginStyles, 'narrative-audio-dock-progress-wrap'),
        cx(localStyles, 'dock-progress-compact')
      )}
      {...pointerHandlers}
    >
      <div className={cx(audioPluginStyles, 'narrative-audio-dock-progress')} aria-hidden="true">
        <div
          className={cx(
            audioPluginStyles,
            `narrative-audio-dock-progress-fill ${inNotes ? 'is-notes' : 'is-story'}`
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      <input
        type="range"
        min={0}
        max={maxVal}
        step={1}
        value={Math.min(currentTime, maxVal)}
        disabled={duration <= 0}
        className={cx(audioPluginStyles, 'narrative-audio-scrub-input')}
        aria-label={`Seek active narration for ${trackTitle}`}
        onChange={(event) => {
          onSeek(Number(event.target.value));
        }}
      />
    </div>
  );
};

interface DockTrackMetaProps {
  readonly activeTrack: ActiveNarrativeAudioTrack;
  readonly inNotes: boolean;
  readonly dockLabel: string;
  readonly timeDisplay: string;
  readonly playbackError: string | null;
}

export const DockTrackMeta: React.FC<DockTrackMetaProps> = ({
  activeTrack,
  inNotes,
  dockLabel,
  timeDisplay,
  playbackError,
}) => (
  <div className={cx(audioPluginStyles, 'narrative-audio-dock-meta')}>
    <span
      className={cx(audioPluginStyles, `narrative-audio-dock-badge ${inNotes ? 'is-notes' : 'is-story'}`)}
      aria-hidden="true"
    >
      {activeTrack.personInitials}
    </span>
    <div className={cx(audioPluginStyles, 'narrative-audio-dock-titles')}>
      <div className={cx(audioPluginStyles, 'narrative-audio-dock-title')}>
        {activeTrack.personSlug && activeTrack.personName ? (
          <Link
            to={`/person/${activeTrack.personSlug}`}
            className={cx(audioPluginStyles, 'narrative-audio-dock-link')}
          >
            {activeTrack.personName}
          </Link>
        ) : null}
        {activeTrack.personName ? (
          <span className={cx(audioPluginStyles, 'narrative-audio-dock-sep')}> · </span>
        ) : null}
        <span>{activeTrack.narrativeTitle}</span>
      </div>
      <div className={cx(audioPluginStyles, 'narrative-audio-dock-sub')}>
        {inNotes ? "Editor's Notes" : dockLabel}
        {' · '}
        <span>{timeDisplay}</span>
      </div>
      {playbackError && (
        <div
          className={cx(audioPluginStyles, 'narrative-audio-dock-error')}
          role="alert"
          data-testid="narrative-audio-dock-error"
        >
          {playbackError}
        </div>
      )}
    </div>
  </div>
);

interface DockPlaybackControlsProps {
  readonly trackTitle: string;
  readonly isPlaying: boolean;
  readonly playbackRate: number;
  readonly notesStart: number | null;
  readonly inNotes: boolean;
  readonly returnLabel: string;
  readonly download: NarrativeAudioDownloadDescriptor;
  readonly onSkip: (deltaSec: number) => void;
  readonly onTogglePlayPause: () => void;
  readonly onCycleSpeed: () => void;
  readonly onSeek: (targetSec: number) => void;
  readonly onDismiss: () => void;
  readonly onOpenPodcast?: (() => void) | undefined;
}

export const DockPlaybackControls: React.FC<DockPlaybackControlsProps> = ({
  trackTitle,
  isPlaying,
  playbackRate,
  notesStart,
  inNotes,
  returnLabel,
  download,
  onSkip,
  onTogglePlayPause,
  onCycleSpeed,
  onSeek,
  onDismiss,
  onOpenPodcast,
}) => (
  <div className={cx(audioPluginStyles, 'narrative-audio-dock-controls')}>
    <button
      type="button"
      className={joinClasses(
        cx(audioPluginStyles, 'narrative-audio-dock-btn narrative-audio-skip-btn'),
        cx(localStyles, 'dock-btn-control tactile-btn')
      )}
      onClick={() => {
        onSkip(-15);
      }}
      aria-label="-15s — Rewind 15 seconds"
    >
      -15s
    </button>
    <button
      type="button"
      className={joinClasses(
        cx(audioPluginStyles, 'narrative-audio-dock-play'),
        cx(localStyles, 'tactile-btn')
      )}
      onClick={onTogglePlayPause}
      aria-label={isPlaying ? 'Pause narration' : 'Resume narration'}
      aria-pressed={isPlaying}
    >
      <TransportPlayPauseIcon playing={isPlaying} />
    </button>
    <button
      type="button"
      className={joinClasses(
        cx(audioPluginStyles, 'narrative-audio-dock-btn narrative-audio-skip-btn'),
        cx(localStyles, 'dock-btn-control tactile-btn')
      )}
      onClick={() => {
        onSkip(15);
      }}
      aria-label="+15s — Forward 15 seconds"
    >
      +15s
    </button>
    <button
      type="button"
      className={joinClasses(
        cx(audioPluginStyles, 'narrative-audio-dock-btn'),
        cx(localStyles, 'dock-btn-control tactile-btn')
      )}
      onClick={onCycleSpeed}
      aria-label={`Playback speed ${playbackRate}×`}
    >
      {playbackRate}×
    </button>
    {notesStart !== null && (
      <button
        type="button"
        className={joinClasses(
          cx(audioPluginStyles, 'narrative-audio-dock-btn'),
          cx(localStyles, 'dock-btn-control tactile-btn')
        )}
        onClick={() => {
          onSeek(inNotes ? 0 : notesStart);
        }}
      >
        {inNotes ? returnLabel : 'Notes'}
      </button>
    )}
    {download.href && (
      <a
        href={download.href}
        download={download.filename}
        className={joinClasses(
          cx(audioPluginStyles, 'narrative-audio-dock-btn narrative-audio-dock-download'),
          cx(localStyles, 'dock-btn-control tactile-btn')
        )}
        data-testid="narrative-audio-dock-download-link"
        aria-label={`Download ${download.formatLabel} for ${trackTitle}`}
        title={`Download ${download.formatLabel}`}
      >
        <DownloadIcon />
      </a>
    )}
    {onOpenPodcast && (
      <button
        type="button"
        className={joinClasses(
          cx(audioPluginStyles, 'narrative-audio-dock-btn narrative-audio-dock-download'),
          cx(localStyles, 'dock-btn-control tactile-btn')
        )}
        data-testid="narrative-audio-dock-podcast-btn"
        aria-label="Subscribe to family podcast"
        title="Subscribe to family podcast"
        onClick={onOpenPodcast}
      >
        <PodcastSubscribeIcon />
      </button>
    )}
    <button
      type="button"
      className={joinClasses(
        cx(audioPluginStyles, 'narrative-audio-dock-dismiss'),
        cx(localStyles, 'dock-btn-control tactile-btn')
      )}
      onClick={onDismiss}
      aria-label="Close audio player"
      title="Close audio player"
    >
      ×
    </button>
  </div>
);
