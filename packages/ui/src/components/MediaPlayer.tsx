import { type MediaItem, resolveEffectiveLiving } from '@kinloom/core';
import type React from 'react';
import { useCallback, useContext, useMemo, useRef, useState } from 'react';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { ArchiveDataContext } from '../context/archiveDataContextCore.js';
import { buildSafeMediaSessionArtwork, useMediaSession } from '../hooks/useMediaSession.js';
import { cx } from '../lib/cx.js';
import { formatDurationSeconds } from '../lib/formatDuration.js';
import { buildNarrativeAudioDownload } from '../lib/narrativeAudioDownload.js';
import audioPluginStyles from '../plugins/narrativeAudioPlugin.module.css';
import { useKinloomPlugins } from '../plugins/PluginContext.js';
import overlayStyles from '../styles/Overlays.module.css';
import { ArchivalPdfViewer, supportsInlinePdfViewer } from './ArchivalPdfViewer.js';
import { ArchivalImage, resolveAssetUrl } from './Atoms.js';
import atomStyles from './Atoms.module.css';
import { AudioScrubBar } from './AudioScrubBar.js';
import mediaGalleryStyles from './MediaGallery.module.css';

export { ArchivalPdfViewer, formatDurationSeconds, supportsInlinePdfViewer };

const BANNED_ALT_LEAD_IN = /^(?:this\s+is\s+(?:an?\s+)?)?(?:image|photo|picture)\s+of\s+/i;

function sanitizeMediaAltText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  let cleaned = trimmed.replace(BANNED_ALT_LEAD_IN, '').trim();
  if (!cleaned) {
    return '';
  }
  if (cleaned.length > 6 && cleaned === cleaned.toUpperCase() && /[A-Z]/.test(cleaned)) {
    cleaned = cleaned.charAt(0) + cleaned.slice(1).toLowerCase();
  } else {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  return cleaned;
}

export interface MediaPlayerProps {
  media: MediaItem;
  baseUrl?: string | undefined;
  /** Render compact card preview (poster/thumbnail) vs full interactive player. */
  variant?: 'preview' | 'full' | undefined;
  className?: string | undefined;
  /** Set true when the visible caption is rendered adjacent to the image so `alt` is not duplicated. */
  hideRedundantAlt?: boolean | undefined;
}

const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['mp4', 'webm', 'mov', 'm4v']);
const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set(['mp3', 'm4a', 'ogg', 'wav', 'flac']);
const AUDIO_SPEEDS: readonly number[] = [1, 1.25, 1.5];

function getLowerExtension(filePath: string): string {
  const qIdx = filePath.indexOf('?');
  const pathname = qIdx === -1 ? filePath : filePath.slice(0, qIdx);
  const dotIdx = pathname.lastIndexOf('.');
  if (dotIdx === -1) {
    return '';
  }
  return pathname.slice(dotIdx + 1).toLowerCase();
}

export function isVideoMedia(media: MediaItem): boolean {
  if (media.kind === 'video_story') {
    return true;
  }
  const mime = media.mime_type?.toLowerCase() ?? '';
  if (mime.startsWith('video/')) {
    return true;
  }
  return VIDEO_EXTENSIONS.has(getLowerExtension(media.file));
}

export function isAudioMedia(media: MediaItem): boolean {
  if (media.kind === 'audio_oral_history') {
    return true;
  }
  const mime = media.mime_type?.toLowerCase() ?? '';
  if (mime.startsWith('audio/')) {
    return true;
  }
  return AUDIO_EXTENSIONS.has(getLowerExtension(media.file));
}

export function isPdfMedia(media: MediaItem): boolean {
  const mime = media.mime_type?.toLowerCase() ?? '';
  if (mime === 'application/pdf') {
    return true;
  }
  return getLowerExtension(media.file) === 'pdf';
}

export function formatAudioTimecode(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '00:00';
  }
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Optically centered Play / Pause SVG icon:
 * Play polygon `points="5,2.8 14,8 5,13.2"` shifts +16.67% rightward so centroid sits at `(8, 8)`.
 */
const MediaPlayPauseIcon: React.FC<{ readonly playing: boolean; readonly size?: number }> = ({
  playing,
  size = 15,
}) => (
  <svg
    className={cx(audioPluginStyles, 'narrative-audio-transport-icon')}
    width={size}
    height={size}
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

const MediaDownloadIcon: React.FC = () => (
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

const AudioTransportControls: React.FC<{
  readonly caption: string;
  readonly playbackRate: number;
  readonly onCycleSpeed: () => void;
  readonly download: ReturnType<typeof buildNarrativeAudioDownload>;
  readonly transcriptSrc: string | undefined;
}> = ({ caption, playbackRate, onCycleSpeed, download, transcriptSrc }) => (
  <div className={cx(audioPluginStyles, 'narrative-audio-bar-controls')}>
    <button
      type="button"
      className={cx(audioPluginStyles, 'narrative-audio-pill')}
      onClick={onCycleSpeed}
      aria-label={`Playback speed ${playbackRate}×`}
    >
      {playbackRate}×
    </button>

    {download.href && (
      <a
        href={download.href}
        download={download.filename}
        className={cx(audioPluginStyles, 'narrative-audio-pill narrative-audio-download-btn')}
        data-testid="media-player-download-link"
        aria-label={`Download ${download.formatLabel} for ${caption}`}
      >
        <MediaDownloadIcon />
        <span>Download {download.formatLabel}</span>
      </a>
    )}

    {transcriptSrc && (
      <a href={transcriptSrc} target="_blank" rel="noreferrer" className={cx(atomStyles, 'ink-link-btn')}>
        Read transcript ↗
      </a>
    )}
  </div>
);

interface ArchivalAudioPlayerProps {
  readonly media: MediaItem;
  readonly src: string;
  readonly transcriptSrc: string | undefined;
  readonly className: string | undefined;
}

function getPositiveDuration(seconds: number | null | undefined): number {
  return seconds !== undefined && seconds !== null && seconds > 0 ? seconds : 0;
}

function resolveArchivalMediaSessionArtwork(
  media: MediaItem,
  archiveData: React.ContextType<typeof ArchiveDataContext>
) {
  const linkedPersonIds = media.person_ids?.length
    ? media.person_ids
    : media.person_id
      ? [media.person_id]
      : [];
  const privacy = archiveData?.siteConfig.privacy;
  const referenceYear = privacy?.referenceYear ?? new Date().getUTCFullYear();
  const allLinkedPeopleVerifiedDeceased =
    linkedPersonIds.length > 0 &&
    linkedPersonIds.every((pid) => {
      const person = archiveData?.peopleById.get(pid);
      if (!person) {
        return false;
      }
      return (
        person.full_name.trim().toLowerCase() !== 'living' &&
        !resolveEffectiveLiving(person, privacy, referenceYear)
      );
    });
  const candidatePoster = media.poster_url || media.thumb_file || null;
  const resolvedCandidateArtwork =
    allLinkedPeopleVerifiedDeceased && candidatePoster
      ? resolveAssetUrl(candidatePoster, archiveData?.baseUrl)
      : null;
  return buildSafeMediaSessionArtwork({
    candidateUrl: resolvedCandidateArtwork,
    isLivingSubject: !allLinkedPeopleVerifiedDeceased,
    baseUrl: archiveData?.baseUrl,
  });
}

interface UseArchivalAudioMediaSessionOptions {
  readonly media: MediaItem;
  readonly archiveData: React.ContextType<typeof ArchiveDataContext>;
  readonly active: boolean;
  readonly isPlaying: boolean;
  readonly currentTime: number;
  readonly totalSec: number;
  readonly playbackRate: number;
  readonly onPlay: () => void;
  readonly onPause: () => void;
  readonly onSeek: (nextSeconds: number) => void;
}

function useArchivalAudioMediaSession({
  media,
  archiveData,
  active,
  isPlaying,
  currentTime,
  totalSec,
  playbackRate,
  onPlay,
  onPause,
  onSeek,
}: UseArchivalAudioMediaSessionOptions): void {
  const archiveTitle = archiveData?.siteConfig.site.title || 'Kinloom';
  const archivalArtwork = useMemo(
    () => resolveArchivalMediaSessionArtwork(media, archiveData),
    [media, archiveData]
  );

  useMediaSession({
    active,
    title: media.caption || 'Oral History Recording',
    artist: 'Oral History Recording',
    album: archiveTitle,
    artwork: archivalArtwork,
    playbackState: !active ? 'none' : isPlaying ? 'playing' : 'paused',
    duration: totalSec > 0 ? totalSec : undefined,
    position: currentTime,
    playbackRate,
    handlers: {
      play: onPlay,
      pause: onPause,
      seekbackward: (details) => {
        onSeek(currentTime - (details?.seekOffset ?? 15));
      },
      seekforward: (details) => {
        onSeek(currentTime + (details?.seekOffset ?? 15));
      },
      seekto: (details) => {
        if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
          onSeek(details.seekTime);
        }
      },
    },
  });
}

const ArchivalAudioPlayer: React.FC<ArchivalAudioPlayerProps> = ({
  media,
  src,
  transcriptSrc,
  className,
}) => {
  const archiveData = useContext(ArchiveDataContext);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const initialDuration = getPositiveDuration(media.duration_seconds);
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasActivated, setHasActivated] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number>(initialDuration);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [prevDurationProp, setPrevDurationProp] = useState(media.duration_seconds);

  if (media.duration_seconds !== prevDurationProp) {
    setPrevDurationProp(media.duration_seconds);
    setIsPlaying(false);
    setHasActivated(false);
    setCurrentTime(0);
    setDuration(initialDuration);
    setPlaybackError(null);
  }

  const seekToSeconds = useCallback(
    (nextSeconds: number) => {
      const clamped = Math.max(0, duration > 0 ? Math.min(duration, nextSeconds) : nextSeconds);
      setCurrentTime(clamped);
      if (audioRef.current) {
        audioRef.current.currentTime = clamped;
      }
    },
    [duration]
  );

  const startPlayback = useCallback(() => {
    const el = audioRef.current;
    if (!el) {
      return;
    }
    setPlaybackError(null);
    el.playbackRate = playbackRate;
    setHasActivated(true);
    setIsPlaying(true);
    try {
      const playResult = el.play();
      if (playResult && typeof playResult.catch === 'function') {
        void playResult.catch(() => {
          setIsPlaying(false);
        });
      }
    } catch {
      // jsdom does not implement HTMLMediaElement.prototype.play
    }
  }, [playbackRate]);

  const pausePlayback = useCallback(() => {
    const el = audioRef.current;
    if (el) {
      try {
        el.pause();
      } catch {
        // jsdom does not implement HTMLMediaElement.prototype.pause
      }
    }
    setIsPlaying(false);
  }, []);

  const togglePlay = useCallback(() => {
    if (isPlaying) {
      pausePlayback();
      return;
    }
    startPlayback();
  }, [isPlaying, pausePlayback, startPlayback]);

  const cycleSpeed = useCallback(() => {
    const idx = AUDIO_SPEEDS.indexOf(playbackRate);
    const next = AUDIO_SPEEDS[(idx + 1) % AUDIO_SPEEDS.length] ?? 1;
    if (audioRef.current) {
      audioRef.current.playbackRate = next;
    }
    setPlaybackRate(next);
  }, [playbackRate]);

  const totalSec = duration > 0 ? duration : (media.duration_seconds ?? 0);
  const progressPct = totalSec > 0 ? Math.min(100, (currentTime / totalSec) * 100) : 0;
  const currentClock = formatAudioTimecode(currentTime);
  const totalClock = totalSec > 0 ? formatAudioTimecode(totalSec) : null;

  useArchivalAudioMediaSession({
    media,
    archiveData,
    active: hasActivated,
    isPlaying,
    currentTime,
    totalSec,
    playbackRate,
    onPlay: startPlayback,
    onPause: pausePlayback,
    onSeek: seekToSeconds,
  });
  const download = buildNarrativeAudioDownload({
    src,
    narrativeSlug: media.id,
    narrativeTitle: media.caption || media.id,
    narrativeKind: 'memoir',
  });

  return (
    <div
      className={cx(mediaGalleryStyles, className ?? 'media-player-shell media-player-audio')}
      data-testid="media-player-audio"
    >
      <audio
        ref={audioRef}
        preload="metadata"
        className={cx(audioPluginStyles, 'narrative-audio-hidden-el')}
        aria-label={media.caption}
        onLoadedMetadata={(e) => {
          const elDur = e.currentTarget.duration;
          if (Number.isFinite(elDur) && elDur > 0) {
            setDuration(elDur);
          }
          setPlaybackError(null);
        }}
        onTimeUpdate={(e) => {
          setCurrentTime(e.currentTarget.currentTime);
        }}
        onPlay={() => {
          setIsPlaying(true);
        }}
        onPause={() => {
          setIsPlaying(false);
        }}
        onEnded={() => {
          setIsPlaying(false);
        }}
        onError={() => {
          setIsPlaying(false);
          setPlaybackError('Oral history audio could not be loaded.');
        }}
      >
        <source src={src} type={media.mime_type ?? undefined} />
      </audio>

      <div className={cx(audioPluginStyles, 'media-archival-audio-card')}>
        <div className={cx(audioPluginStyles, 'media-archival-audio-row')}>
          <button
            type="button"
            className={cx(audioPluginStyles, 'narrative-audio-play-btn')}
            onClick={togglePlay}
            aria-label={isPlaying ? `Pause ${media.caption}` : `Play ${media.caption}`}
            aria-pressed={isPlaying}
          >
            <MediaPlayPauseIcon playing={isPlaying} />
          </button>

          <div className={cx(audioPluginStyles, 'narrative-audio-bar-main')}>
            <div className={cx(audioPluginStyles, 'narrative-audio-bar-top')}>
              <span className={cx(audioPluginStyles, 'narrative-audio-voice-label')}>
                Oral History Recording
              </span>
              <span className={cx(audioPluginStyles, 'narrative-audio-time')}>
                {totalClock ? `${currentClock}\u00A0/\u00A0${totalClock}` : currentClock}
              </span>
            </div>

            <AudioScrubBar
              ariaLabel={`Seek position for ${media.caption}`}
              value={currentTime}
              duration={totalSec}
              unit="seconds"
              className={cx(
                audioPluginStyles,
                totalSec <= 0 ? 'narrative-audio-scrub-wrap is-disabled' : 'narrative-audio-scrub-wrap'
              )}
              inputClassName={cx(audioPluginStyles, 'narrative-audio-scrub-input')}
              track={
                <div className={cx(audioPluginStyles, 'narrative-audio-scrub-track')} aria-hidden="true">
                  <div
                    className={cx(audioPluginStyles, 'narrative-audio-scrub-bg-story')}
                    style={{ width: '100%' }}
                  />
                  <div
                    className={cx(audioPluginStyles, 'narrative-audio-scrub-fill-story')}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              }
              onSeek={seekToSeconds}
            />
          </div>

          <AudioTransportControls
            caption={media.caption}
            playbackRate={playbackRate}
            onCycleSpeed={cycleSpeed}
            download={download}
            transcriptSrc={transcriptSrc}
          />
        </div>

        {playbackError && (
          <div className={cx(audioPluginStyles, 'narrative-audio-error')} role="alert">
            {playbackError}
          </div>
        )}
      </div>
    </div>
  );
};

const VideoMediaView: React.FC<{
  readonly media: MediaItem;
  readonly src: string;
  readonly effectiveBase: string | undefined;
  readonly imageAlt: string;
  readonly variant: 'preview' | 'full';
  readonly className: string | undefined;
}> = ({ media, src, effectiveBase, imageAlt, variant, className }) => {
  const posterSrc = media.poster_url ? resolveAssetUrl(media.poster_url, effectiveBase) : undefined;
  const transcriptSrc = media.transcript_url
    ? resolveAssetUrl(media.transcript_url, effectiveBase)
    : undefined;
  const durationLabel = formatDurationSeconds(media.duration_seconds);

  if (variant === 'preview' && posterSrc) {
    return (
      <div className={cx(mediaGalleryStyles, className ?? 'media-player-preview media-player-video-preview')}>
        <ArchivalImage
          src={posterSrc}
          alt={imageAlt}
          frameStyle={{ width: '100%' }}
          className={cx(mediaGalleryStyles, 'person-media-thumb')}
          loading="lazy"
          fallbackCaption={media.caption}
        />
        <span className={cx(mediaGalleryStyles, 'media-play-badge')} aria-hidden="true">
          <span className={cx(audioPluginStyles, 'media-archival-badge-icon')}>
            <MediaPlayPauseIcon playing={false} size={11} />
          </span>
          {durationLabel ?? 'Video'}
        </span>
      </div>
    );
  }
  return (
    <div className={cx(mediaGalleryStyles, className ?? 'media-player-shell media-player-video')}>
      <video
        controls
        playsInline
        preload="metadata"
        poster={posterSrc}
        className={cx(mediaGalleryStyles, 'media-player-video-el')}
        aria-label={media.caption}
      >
        <source src={src} type={media.mime_type ?? undefined} />
        {transcriptSrc && <track kind="captions" src={transcriptSrc} label="Transcript captions" default />}
      </video>
      {durationLabel && (
        <div className={cx(mediaGalleryStyles, 'media-player-meta')}>Duration: {durationLabel}</div>
      )}
    </div>
  );
};

const AudioMediaView: React.FC<{
  readonly media: MediaItem;
  readonly src: string;
  readonly effectiveBase: string | undefined;
  readonly variant: 'preview' | 'full';
  readonly className: string | undefined;
}> = ({ media, src, effectiveBase, variant, className }) => {
  const durationLabel = formatDurationSeconds(media.duration_seconds);
  if (variant === 'preview') {
    return (
      <div className={cx(mediaGalleryStyles, className ?? 'media-player-preview media-player-audio-preview')}>
        <span className={cx(audioPluginStyles, 'media-archival-preview-play')} aria-hidden="true">
          <MediaPlayPauseIcon playing={false} size={14} />
        </span>
        <span className={cx(mediaGalleryStyles, 'media-audio-label')}>
          Oral History{durationLabel ? ` · ${durationLabel}` : ''}
        </span>
      </div>
    );
  }
  const transcriptSrc = media.transcript_url
    ? resolveAssetUrl(media.transcript_url, effectiveBase)
    : undefined;
  return <ArchivalAudioPlayer media={media} src={src} transcriptSrc={transcriptSrc} className={className} />;
};

const ImageMediaView: React.FC<{
  readonly media: MediaItem;
  readonly src: string;
  readonly effectiveBase: string | undefined;
  readonly imageAlt: string;
  readonly variant: 'preview' | 'full';
  readonly className: string | undefined;
}> = ({ media, src, effectiveBase, imageAlt, variant, className }) => {
  const imgSrc =
    variant === 'preview' && media.thumb_file ? resolveAssetUrl(media.thumb_file, effectiveBase) : src;
  const fallbackClassName =
    variant === 'preview'
      ? cx(mediaGalleryStyles, 'person-media-thumb')
      : cx(overlayStyles, 'scan-page-img-full');
  return (
    <ArchivalImage
      src={imgSrc}
      alt={imageAlt}
      loading={variant === 'full' ? 'eager' : 'lazy'}
      frameStyle={{ width: '100%' }}
      fallbackCaption={media.caption}
      className={className ?? fallbackClassName}
    />
  );
};

export const MediaPlayer: React.FC<MediaPlayerProps> = ({
  media,
  baseUrl,
  variant = 'full',
  className,
  hideRedundantAlt = false,
}) => {
  const { mediaRenderers } = useKinloomPlugins();
  const { baseUrl: contextBaseUrl } = useArchiveData();
  const effectiveBase = baseUrl ?? contextBaseUrl;
  const src = resolveAssetUrl(media.file, effectiveBase);
  const imageAlt = hideRedundantAlt ? '' : sanitizeMediaAltText(media.caption);

  const matchedRenderer = mediaRenderers.find((renderer) => renderer.match(media));
  if (matchedRenderer) {
    return (
      <div className={className ?? 'media-player-plugin-wrap'}>{matchedRenderer.render({ media, src })}</div>
    );
  }

  if (isVideoMedia(media)) {
    return (
      <VideoMediaView
        media={media}
        src={src}
        effectiveBase={effectiveBase}
        imageAlt={imageAlt}
        variant={variant}
        className={className}
      />
    );
  }

  if (isAudioMedia(media)) {
    return (
      <AudioMediaView
        media={media}
        src={src}
        effectiveBase={effectiveBase}
        variant={variant}
        className={className}
      />
    );
  }

  if (isPdfMedia(media)) {
    return (
      <ArchivalPdfViewer
        media={media}
        src={src}
        effectiveBase={effectiveBase}
        imageAlt={imageAlt}
        variant={variant}
        className={className}
      />
    );
  }

  return (
    <ImageMediaView
      media={media}
      src={src}
      effectiveBase={effectiveBase}
      imageAlt={imageAlt}
      variant={variant}
      className={className}
    />
  );
};
