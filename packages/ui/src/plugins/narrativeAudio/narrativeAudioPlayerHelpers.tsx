import type React from 'react';
import { memo } from 'react';
import { Link } from 'react-router-dom';
import { AudioScrubBar } from '../../components/AudioScrubBar.js';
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
  useNarrativeAudioTime,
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

export const ShareLinkIcon: React.FC = () => (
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
    <circle cx="12" cy="3.5" r="1.75" />
    <circle cx="4" cy="8" r="1.75" />
    <circle cx="12" cy="12.5" r="1.75" />
    <path d="M5.55 7.1 10.45 4.4M5.55 8.9l4.9 2.7" />
  </svg>
);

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
  track: ActiveNarrativeAudioTrack,
  currentTime: number
): MarginTrackMetrics {
  const isThisTrack = audio.activeTrack?.narrativeId === track.narrativeId;
  const isPlayingThis = isThisTrack && audio.isPlaying;
  const trackError = isThisTrack ? audio.playbackError : null;
  const labels = resolveNarrativeAudioLabels(track);
  const currentSec = isThisTrack ? currentTime : 0;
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
  const hasNotesSegment = notesStart !== null && splitPct < 100;
  const inNotes = notesStart !== null && currentSec >= notesStart;

  return (
    <AudioScrubBar
      ariaLabel={`Seek position for ${trackTitle}`}
      value={currentSec}
      duration={totalSec}
      unit="seconds"
      sectionContext={inNotes ? "Editor's notes" : undefined}
      className={cx(
        audioPluginStyles,
        totalSec <= 0 ? 'narrative-audio-scrub-wrap is-disabled' : 'narrative-audio-scrub-wrap'
      )}
      inputClassName={cx(audioPluginStyles, 'narrative-audio-scrub-input')}
      track={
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
      }
      onSeek={onSeek}
    />
  );
};

interface MarginBarControlsProps {
  readonly trackTitle: string;
  readonly currentSec?: number | undefined;
  readonly playbackRate: number;
  readonly notesStart: number | null;
  readonly notesStartLabel: string | null;
  readonly inNotes: boolean;
  readonly returnLabel: string;
  readonly download: NarrativeAudioDownloadDescriptor;
  readonly shareFeedback?: 'idle' | 'copied' | 'shared' | undefined;
  readonly onCycleSpeed: () => void;
  readonly onJumpNotes: (targetSec: number) => void;
  readonly onShare?: (() => void) | undefined;
  readonly onOpenPodcast?: (() => void) | undefined;
}

function buildShareButtonAriaLabel(
  trackTitle: string,
  currentSec: number | undefined,
  feedback: 'idle' | 'copied' | 'shared' | undefined
): string {
  const timeLabel = formatDurationSeconds(currentSec ?? 0) ?? '0:00';
  if (feedback === 'copied') {
    return `Copied link at ${timeLabel} for ${trackTitle}`;
  }
  if (feedback === 'shared') {
    return `Shared link at ${timeLabel} for ${trackTitle}`;
  }
  return `Share link at ${timeLabel} for ${trackTitle}`;
}

export const MarginBarControls: React.FC<MarginBarControlsProps> = ({
  trackTitle,
  currentSec,
  playbackRate,
  notesStart,
  notesStartLabel,
  inNotes,
  returnLabel,
  download,
  shareFeedback,
  onCycleSpeed,
  onJumpNotes,
  onShare,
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

    {onShare && (
      <button
        type="button"
        className={joinClasses(
          cx(audioPluginStyles, 'narrative-audio-pill narrative-audio-download-btn'),
          cx(localStyles, 'pill-control tactile-btn')
        )}
        data-testid="narrative-audio-share-btn"
        aria-label={buildShareButtonAriaLabel(trackTitle, currentSec, shareFeedback)}
        onClick={onShare}
      >
        <ShareLinkIcon />
        <span>{shareFeedback === 'copied' ? 'Copied' : shareFeedback === 'shared' ? 'Shared' : 'Share'}</span>
      </button>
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
}) => (
  <AudioScrubBar
    ariaLabel={`Seek active narration for ${trackTitle}`}
    value={currentTime}
    duration={duration}
    unit="seconds"
    sectionContext={inNotes ? "Editor's notes" : undefined}
    className={joinClasses(
      cx(audioPluginStyles, 'narrative-audio-dock-progress-wrap'),
      cx(localStyles, 'dock-progress-compact')
    )}
    inputClassName={cx(audioPluginStyles, 'narrative-audio-scrub-input')}
    track={
      <div className={cx(audioPluginStyles, 'narrative-audio-dock-progress')} aria-hidden="true">
        <div
          className={cx(
            audioPluginStyles,
            `narrative-audio-dock-progress-fill ${inNotes ? 'is-notes' : 'is-story'}`
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    }
    onSeek={onSeek}
  />
);

interface DockLiveProgressScrubBarProps {
  readonly trackTitle: string;
  readonly duration: number;
  readonly notesStart: number | null;
  readonly onSeek: (targetSec: number) => void;
}

export const DockLiveProgressScrubBar: React.FC<DockLiveProgressScrubBarProps> = ({
  trackTitle,
  duration,
  notesStart,
  onSeek,
}) => {
  const currentTime = useNarrativeAudioTime();
  const inNotes = notesStart !== null && currentTime >= notesStart;
  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  return (
    <DockProgressScrubBar
      trackTitle={trackTitle}
      currentTime={currentTime}
      duration={duration}
      pct={pct}
      inNotes={inNotes}
      onSeek={onSeek}
    />
  );
};

const DockTrackBadgeLive: React.FC<{
  readonly initials: string;
  readonly notesStart: number;
}> = ({ initials, notesStart }) => {
  const currentTime = useNarrativeAudioTime();
  const inNotes = currentTime >= notesStart;
  return (
    <span
      className={cx(audioPluginStyles, `narrative-audio-dock-badge ${inNotes ? 'is-notes' : 'is-story'}`)}
      aria-hidden="true"
    >
      {initials}
    </span>
  );
};

const DockTrackBadge: React.FC<{
  readonly initials: string;
  readonly notesStart: number | null;
}> = ({ initials, notesStart }) => {
  if (notesStart !== null) {
    return <DockTrackBadgeLive initials={initials} notesStart={notesStart} />;
  }
  return (
    <span className={cx(audioPluginStyles, 'narrative-audio-dock-badge is-story')} aria-hidden="true">
      {initials}
    </span>
  );
};

const DockTimeReadout: React.FC<{
  readonly dockLabel: string;
  readonly duration: number;
  readonly notesStart: number | null;
}> = ({ dockLabel, duration, notesStart }) => {
  const currentTime = useNarrativeAudioTime();
  const inNotes = notesStart !== null && currentTime >= notesStart;
  const currentLabel = formatDurationSeconds(currentTime) ?? '0:00';
  const totalLabel = duration > 0 ? formatDurationSeconds(duration) : null;
  const timeDisplay = totalLabel ? `${currentLabel}\u00A0/\u00A0${totalLabel}` : currentLabel;
  return (
    <div className={cx(audioPluginStyles, 'narrative-audio-dock-sub')}>
      {inNotes ? "Editor's Notes" : dockLabel}
      {' · '}
      <span>{timeDisplay}</span>
    </div>
  );
};

interface DockTrackMetaProps {
  readonly activeTrack: ActiveNarrativeAudioTrack;
  readonly dockLabel: string;
  readonly duration: number;
  readonly notesStart: number | null;
  readonly playbackError: string | null;
}

export const DockTrackMeta: React.FC<DockTrackMetaProps> = memo(
  ({ activeTrack, dockLabel, duration, notesStart, playbackError }) => (
    <div className={cx(audioPluginStyles, 'narrative-audio-dock-meta')}>
      <DockTrackBadge initials={activeTrack.personInitials} notesStart={notesStart} />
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
        <DockTimeReadout dockLabel={dockLabel} duration={duration} notesStart={notesStart} />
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
  )
);
DockTrackMeta.displayName = 'DockTrackMeta';

const DockNotesToggleButton: React.FC<{
  readonly notesStart: number;
  readonly returnLabel: string;
  readonly onSeek: (targetSec: number) => void;
}> = ({ notesStart, returnLabel, onSeek }) => {
  const currentTime = useNarrativeAudioTime();
  const inNotes = currentTime >= notesStart;
  return (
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
  );
};

const DockShareButton: React.FC<{
  readonly trackTitle: string;
  readonly shareFeedback?: 'idle' | 'copied' | 'shared' | undefined;
  readonly onShare: () => void;
}> = ({ trackTitle, shareFeedback, onShare }) => {
  const currentSec = useNarrativeAudioTime();
  const label = buildShareButtonAriaLabel(trackTitle, currentSec, shareFeedback);
  return (
    <button
      type="button"
      className={joinClasses(
        cx(audioPluginStyles, 'narrative-audio-dock-btn narrative-audio-dock-download'),
        cx(localStyles, 'dock-btn-control tactile-btn')
      )}
      data-testid="narrative-audio-dock-share-btn"
      aria-label={label}
      title={label}
      onClick={onShare}
    >
      <ShareLinkIcon />
    </button>
  );
};

interface DockPlaybackControlsProps {
  readonly trackTitle: string;
  readonly isPlaying: boolean;
  readonly playbackRate: number;
  readonly notesStart: number | null;
  readonly returnLabel: string;
  readonly download: NarrativeAudioDownloadDescriptor;
  readonly shareFeedback?: 'idle' | 'copied' | 'shared' | undefined;
  readonly onSkip: (deltaSec: number) => void;
  readonly onTogglePlayPause: () => void;
  readonly onCycleSpeed: () => void;
  readonly onSeek: (targetSec: number) => void;
  readonly onDismiss: () => void;
  readonly onShare?: (() => void) | undefined;
  readonly onOpenPodcast?: (() => void) | undefined;
}

export const DockPlaybackControls: React.FC<DockPlaybackControlsProps> = memo(
  ({
    trackTitle,
    isPlaying,
    playbackRate,
    notesStart,
    returnLabel,
    download,
    shareFeedback,
    onSkip,
    onTogglePlayPause,
    onCycleSpeed,
    onSeek,
    onDismiss,
    onShare,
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
        <DockNotesToggleButton notesStart={notesStart} returnLabel={returnLabel} onSeek={onSeek} />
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
      {onShare && <DockShareButton trackTitle={trackTitle} shareFeedback={shareFeedback} onShare={onShare} />}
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
  )
);
DockPlaybackControls.displayName = 'DockPlaybackControls';
