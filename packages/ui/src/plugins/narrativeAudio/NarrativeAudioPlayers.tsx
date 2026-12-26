import type React from 'react';
import {
  Suspense,
  use,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { lazyImport } from '../../components/lazyImport.js';
import mediaTransportStyles from '../../components/mediaDownload.module.css';
import { type ShareAudioPreview, ShareInviteModal } from '../../components/ShareInviteModal.js';
import { buildPlainUrl } from '../../components/share/useShareInviteState.js';
import {
  buildNarrativeAudioTargetPath,
  buildShareCopy,
  canUseNativeShare,
  isCoarsePointerMobile,
  triggerNativeShare,
} from '../../components/shareHelpers.js';
import { ArchiveDataContext, type ArchiveDataContextValue } from '../../context/archiveDataContextCore.js';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { resolvePodcastFeedSupport } from '../../lib/feedSupport.js';
import { formatDurationSeconds } from '../../lib/formatDuration.js';
import { buildNarrativeAudioDownload } from '../../lib/narrativeAudioDownload.js';
import audioPluginStyles from '../narrativeAudioPlugin.module.css';
import {
  type ActiveNarrativeAudioTrack,
  NarrativeAudioTimeContext,
  resolveNarrativeAudioLabels,
  useNarrativeAudio,
} from './audioContext.js';
import localStyles from './NarrativeAudio.module.css';
import {
  computeMarginTrackMetrics,
  DockLiveProgressScrubBar,
  DockPlaybackControls,
  DockTrackMeta,
  MarginBarControls,
  MarginScrubBar,
  TransportPlayPauseIcon,
} from './narrativeAudioPlayerHelpers.js';
import { buildNarrativeAudioShareUrl, shareOrCopyLink } from './narrativeAudioShare.js';

const LazySubscribePodcastModal = lazyImport(async () => {
  const module = await import('../../components/SubscribePodcastModal.js');
  return { default: module.SubscribePodcastModal };
});

const DEFAULT_LISTEN_STEP_ID = 'kinloom-narrative-audio:listen-biography';

interface AudioShareModalRequest {
  readonly targetPath: string;
  readonly pageTitle: string | undefined;
  readonly isLiving: boolean;
  readonly audioPreview: ShareAudioPreview | undefined;
}

function stripBaseUrlPrefix(pathname: string, baseUrl: string | undefined): string {
  const trimmed = baseUrl?.trim();
  if (!trimmed || trimmed === '/') {
    return pathname || '/';
  }
  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const prefix = normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
  if (prefix && (pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    return pathname.slice(prefix.length) || '/';
  }
  return pathname || '/';
}

/**
 * Resolves privacy-safe share metadata for an audio track.
 * Living-person privacy state: strictly gates all person/episode titles and artwork on
 * `track.isLivingSubject === false` so living or indeterminate subjects fail closed.
 */
function buildAudioShareRequest(params: {
  readonly track: ActiveNarrativeAudioTrack;
  readonly currentSec: number;
  readonly baseUrl: string | undefined;
  readonly archiveTitle: string;
}): AudioShareModalRequest {
  const { track, currentSec, baseUrl, archiveTitle } = params;
  const isVerifiedNonLiving = track.isLivingSubject === false;
  const isLiving = !isVerifiedNonLiving;
  const rawPathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  const pathname = stripBaseUrlPrefix(rawPathname, baseUrl);
  const targetPath = buildNarrativeAudioTargetPath({
    track,
    currentTimeSeconds: currentSec,
    pathname,
  });
  const safeTitle = isVerifiedNonLiving
    ? track.personName
      ? `${track.personName} — ${track.narrativeTitle}`
      : track.narrativeTitle
    : undefined;
  const audioPreview: ShareAudioPreview | undefined =
    isVerifiedNonLiving && safeTitle
      ? {
          title: safeTitle,
          subtitle: `${archiveTitle} Podcast`,
          durationSeconds: track.duration,
          artworkUrl: track.artworkUrl,
        }
      : undefined;
  return {
    targetPath,
    pageTitle: safeTitle,
    isLiving,
    audioPreview,
  };
}

function useAudioShareModal(archiveData: ArchiveDataContextValue | null): {
  readonly shareFeedback: 'idle' | 'copied' | 'shared';
  readonly shareStatus: string;
  readonly shareRequest: AudioShareModalRequest | null;
  readonly closeShareModal: () => void;
  readonly shareTrackAt: (track: ActiveNarrativeAudioTrack, currentSec: number) => void;
} {
  const [shareFeedback, setShareFeedback] = useState<'idle' | 'copied' | 'shared'>('idle');
  const [shareStatus, setShareStatus] = useState<string>('');
  const [shareRequest, setShareRequest] = useState<AudioShareModalRequest | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const scheduleFeedbackClear = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setShareFeedback('idle');
    }, 1800);
  }, []);

  const closeShareModal = useCallback((): void => {
    setShareRequest(null);
  }, []);

  const shareTrackAt = useCallback(
    (track: ActiveNarrativeAudioTrack, currentSec: number): void => {
      const archiveTitle = archiveData?.siteConfig.site.title || 'Family Archive';
      const request = buildAudioShareRequest({
        track,
        currentSec,
        baseUrl: archiveData?.baseUrl,
        archiveTitle,
      });
      const isPrivate = archiveData?.bundle?.meta.build_mode === 'private';

      if (archiveData) {
        if (!isPrivate && canUseNativeShare() && isCoarsePointerMobile()) {
          const url = buildPlainUrl(request.targetPath, archiveData.baseUrl);
          const copy = buildShareCopy({
            archiveTitle,
            mode: 'page',
            pageTitle: request.pageTitle,
            isLiving: request.isLiving,
            isPrivate: false,
            includeInvite: false,
            url,
          });
          void triggerNativeShare({ title: copy.nativeTitle, url }).then((outcome) => {
            if (outcome === 'shared') {
              setShareFeedback('shared');
              setShareStatus('Shared audio link.');
              scheduleFeedbackClear();
            } else if (outcome === 'unsupported') {
              setShareRequest(request);
            }
          });
          return;
        }
        setShareRequest(request);
        return;
      }

      // Fallback when rendered in isolation without ArchiveDataProvider: fail-closed copy without living names.
      const origin =
        typeof window !== 'undefined' && window.location.origin
          ? window.location.origin
          : 'https://archive.example.org';
      const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
      const url = buildNarrativeAudioShareUrl({
        track,
        currentTimeSeconds: currentSec,
        origin,
        pathname,
      });
      const timeLabel = formatDurationSeconds(currentSec) ?? '0:00';
      const safeTitle = request.pageTitle ?? archiveTitle;
      void shareOrCopyLink({
        title: safeTitle,
        text: request.pageTitle
          ? `Listen to ${request.pageTitle} at ${timeLabel}`
          : `Listen to an audio recording from ${archiveTitle} at ${timeLabel}`,
        url,
      }).then((outcome) => {
        if (outcome === 'shared' || outcome === 'copied') {
          setShareFeedback(outcome);
          setShareStatus(
            outcome === 'shared' ? `Shared link at ${timeLabel}.` : `Link copied at ${timeLabel}.`
          );
          scheduleFeedbackClear();
        } else if (outcome === 'failed') {
          setShareStatus('Unable to copy link automatically.');
        }
      });
    },
    [archiveData, scheduleFeedbackClear]
  );

  return {
    shareFeedback,
    shareStatus,
    shareRequest,
    closeShareModal,
    shareTrackAt,
  };
}

export const NarrativeAudioMarginBar: React.FC<{
  readonly track: ActiveNarrativeAudioTrack;
  readonly onboardingStepId?: string | undefined;
}> = ({ track, onboardingStepId = DEFAULT_LISTEN_STEP_ID }) => {
  const audio = useNarrativeAudio();
  const onboarding = useOptionalOnboarding();
  const archiveData = useContext(ArchiveDataContext);
  const [podcastModalOpen, setPodcastModalOpen] = useState(false);
  const { shareFeedback, shareStatus, shareRequest, closeShareModal, shareTrackAt } =
    useAudioShareModal(archiveData);

  const supportsPodcastFeeds = useMemo(
    () =>
      resolvePodcastFeedSupport(archiveData?.dataSource, archiveData?.siteConfig.site.canonicalUrl)
        .supportsPodcastFeeds,
    [archiveData?.dataSource, archiveData?.siteConfig.site.canonicalUrl]
  );
  if (!audio) {
    return null;
  }

  const isThisTrack = audio.activeTrack?.narrativeId === track.narrativeId;
  const currentTime = isThisTrack ? use(NarrativeAudioTimeContext) : 0;
  const metrics = computeMarginTrackMetrics(audio, track, currentTime);
  const modeClass = metrics.inNotes ? 'is-notes' : 'is-story';

  return (
    <div
      className={cx(audioPluginStyles, `narrative-audio-margin-bar print-hide ${modeClass}`)}
      data-testid="narrative-audio-margin-bar"
      role="region"
      aria-label={`Audio narration for ${track.narrativeTitle}`}
    >
      <button
        type="button"
        className={joinClasses(
          cx(mediaTransportStyles, 'narrative-audio-play-btn'),
          cx(audioPluginStyles, `narrative-audio-play-btn narrative-audio-play-btn-labeled ${modeClass}`),
          cx(localStyles, 'tactile-btn')
        )}
        onClick={() => {
          if (!metrics.isPlayingThis) {
            onboarding?.completeStep(onboardingStepId);
          }
          audio.toggleTrack(track);
        }}
        aria-label={
          metrics.isPlayingThis ? `Pause ${track.narrativeTitle}` : `Listen to ${track.narrativeTitle}`
        }
        aria-pressed={metrics.isPlayingThis}
      >
        <TransportPlayPauseIcon playing={metrics.isPlayingThis} />
        <span className={cx(audioPluginStyles, 'narrative-audio-play-label')}>
          {metrics.isPlayingThis ? 'Pause' : 'Listen'}
        </span>
      </button>

      <div
        className={joinClasses(
          cx(mediaTransportStyles, 'narrative-audio-bar-main'),
          cx(localStyles, 'margin-bar-main')
        )}
      >
        <div
          className={joinClasses(
            cx(mediaTransportStyles, 'narrative-audio-bar-top'),
            cx(audioPluginStyles, 'narrative-audio-bar-top')
          )}
        >
          <span
            className={joinClasses(
              cx(mediaTransportStyles, 'narrative-audio-voice-label'),
              cx(audioPluginStyles, `narrative-audio-voice-label ${modeClass}`)
            )}
          >
            {metrics.inNotes ? "Editor's Notes" : metrics.labels.marginLabel}
          </span>
          <span className={cx(mediaTransportStyles, 'narrative-audio-time')}>{metrics.timeDisplay}</span>
        </div>

        <MarginScrubBar
          trackTitle={track.narrativeTitle}
          currentSec={metrics.currentSec}
          totalSec={metrics.totalSec}
          notesStart={metrics.notesStart}
          pct={metrics.pct}
          splitPct={metrics.splitPct}
          onSeek={(targetSec) => {
            audio.seekTrack(track, targetSec);
          }}
        />
      </div>

      <MarginBarControls
        trackTitle={track.narrativeTitle}
        currentSec={metrics.currentSec}
        playbackRate={audio.playbackRate}
        notesStart={metrics.notesStart}
        notesStartLabel={metrics.notesStartLabel}
        inNotes={metrics.inNotes}
        returnLabel={metrics.labels.returnLabel}
        download={metrics.download}
        shareFeedback={shareFeedback}
        onCycleSpeed={() => {
          audio.cycleSpeed();
        }}
        onJumpNotes={(targetSec) => {
          onboarding?.completeStep(onboardingStepId);
          audio.seekTrack(track, targetSec, true);
        }}
        onShare={() => {
          shareTrackAt(track, isThisTrack ? audio.getCurrentTime() : 0);
        }}
        onOpenPodcast={
          supportsPodcastFeeds
            ? () => {
                setPodcastModalOpen(true);
              }
            : undefined
        }
      />

      {shareStatus && (
        <output aria-live="polite" className={cx(localStyles, 'sr-only')}>
          {shareStatus}
        </output>
      )}

      {podcastModalOpen && (
        <Suspense fallback={null}>
          <LazySubscribePodcastModal
            open={true}
            onClose={() => {
              setPodcastModalOpen(false);
            }}
          />
        </Suspense>
      )}

      {shareRequest && archiveData && (
        <ShareInviteModal
          open={true}
          onClose={closeShareModal}
          mode="page"
          shareKind="episode"
          targetPath={shareRequest.targetPath}
          pageTitle={shareRequest.pageTitle}
          isLiving={shareRequest.isLiving}
          audioPreview={shareRequest.audioPreview}
        />
      )}

      {metrics.trackError && (
        <div
          className={cx(mediaTransportStyles, 'narrative-audio-error')}
          role="alert"
          data-testid="narrative-audio-error"
        >
          {metrics.trackError}
        </div>
      )}
    </div>
  );
};

const COMPACT_DOCK_MEDIA_QUERY = '(max-width: 480px)';

function subscribeCompactDockViewport(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mq = window.matchMedia(COMPACT_DOCK_MEDIA_QUERY);
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onStoreChange);
    return () => {
      mq.removeEventListener('change', onStoreChange);
    };
  }
  return () => {};
}

function getCompactDockViewportSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(COMPACT_DOCK_MEDIA_QUERY).matches;
}

function getCompactDockViewportServerSnapshot(): boolean {
  return false;
}

export const NarrativeAudioDock: React.FC<{
  readonly onboardingStepId?: string | undefined;
}> = ({ onboardingStepId = DEFAULT_LISTEN_STEP_ID }) => {
  const audio = useNarrativeAudio();
  const onboarding = useOptionalOnboarding();
  const archiveData = useContext(ArchiveDataContext);
  const [podcastModalOpen, setPodcastModalOpen] = useState(false);
  const { shareFeedback, shareStatus, shareRequest, closeShareModal, shareTrackAt } =
    useAudioShareModal(archiveData);
  const dockRef = useRef<HTMLElement | null>(null);
  const hasActiveTrack = Boolean(audio?.activeTrack);
  const supportsPodcastFeeds = useMemo(
    () =>
      resolvePodcastFeedSupport(archiveData?.dataSource, archiveData?.siteConfig.site.canonicalUrl)
        .supportsPodcastFeeds,
    [archiveData?.dataSource, archiveData?.siteConfig.site.canonicalUrl]
  );
  const isCompactViewport = useSyncExternalStore(
    subscribeCompactDockViewport,
    getCompactDockViewportSnapshot,
    getCompactDockViewportServerSnapshot
  );

  const activeTrack = audio?.activeTrack ?? null;
  const labels = useMemo(
    () => (activeTrack ? resolveNarrativeAudioLabels(activeTrack) : null),
    [activeTrack]
  );
  const download = useMemo(
    () => (activeTrack ? buildNarrativeAudioDownload(activeTrack) : null),
    [activeTrack]
  );

  const handleOpenPodcast = useCallback(() => {
    setPodcastModalOpen(true);
  }, []);

  const handleTogglePlayPause = useCallback(() => {
    if (!audio) {
      return;
    }
    if (!audio.isPlaying) {
      onboarding?.completeStep(onboardingStepId);
    }
    audio.togglePlayPause();
  }, [audio, onboarding, onboardingStepId]);

  const handleShare = useCallback(() => {
    if (!audio?.activeTrack) {
      return;
    }
    shareTrackAt(audio.activeTrack, audio.getCurrentTime());
  }, [audio, shareTrackAt]);

  useEffect(() => {
    if (!hasActiveTrack || typeof document === 'undefined') {
      return;
    }

    const rootEl = document.documentElement;
    const dockEl = dockRef.current;

    const resolveFallbackClearance = (): string => {
      const isMobile =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 768px)').matches;
      return isMobile ? 'calc(104px + env(safe-area-inset-bottom, 0px))' : '68px';
    };

    const syncClearance = (measuredHeight?: number | undefined): void => {
      const height =
        typeof measuredHeight === 'number' && measuredHeight > 0
          ? measuredHeight
          : (dockEl?.getBoundingClientRect().height ?? 0);
      if (height > 0) {
        rootEl.style.setProperty('--audio-dock-clearance', `${Math.ceil(height) + 12}px`);
      } else {
        rootEl.style.setProperty('--audio-dock-clearance', resolveFallbackClearance());
      }
    };

    syncClearance();

    if (!dockEl || typeof ResizeObserver === 'undefined') {
      return () => {
        rootEl.style.removeProperty('--audio-dock-clearance');
      };
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      const borderBoxHeight = entry?.borderBoxSize?.[0]?.blockSize;
      const contentHeight = entry?.contentRect?.height;
      syncClearance(borderBoxHeight ?? contentHeight);
    });
    observer.observe(dockEl);

    return () => {
      observer.disconnect();
      rootEl.style.removeProperty('--audio-dock-clearance');
    };
  }, [hasActiveTrack]);

  if (!audio || !activeTrack || !labels || !download) {
    return null;
  }

  return (
    <>
      <div className={cx(localStyles, 'dock-page-clearance')} aria-hidden="true" />
      <aside
        ref={dockRef}
        className={joinClasses(
          cx(audioPluginStyles, 'narrative-audio-dock print-hide'),
          cx(localStyles, 'dock-layer')
        )}
        data-testid="narrative-audio-dock"
        aria-label="Persistent narrative audio player"
      >
        <DockLiveProgressScrubBar
          trackTitle={activeTrack.narrativeTitle}
          duration={audio.duration}
          notesStart={activeTrack.editorNotesStart}
          onSeek={audio.seek}
        />

        <div
          className={joinClasses(
            cx(audioPluginStyles, 'narrative-audio-dock-inner'),
            cx(localStyles, 'dock-inner-safe')
          )}
        >
          <DockTrackMeta
            activeTrack={activeTrack}
            dockLabel={labels.dockLabel}
            duration={audio.duration}
            notesStart={activeTrack.editorNotesStart}
            playbackError={audio.playbackError}
          />

          <DockPlaybackControls
            trackTitle={activeTrack.narrativeTitle}
            isPlaying={audio.isPlaying}
            playbackRate={audio.playbackRate}
            notesStart={activeTrack.editorNotesStart}
            returnLabel={labels.returnLabel}
            download={download}
            shareFeedback={shareFeedback}
            onSkip={audio.skip}
            onTogglePlayPause={handleTogglePlayPause}
            onCycleSpeed={audio.cycleSpeed}
            onSeek={audio.seek}
            onDismiss={audio.dismiss}
            onShare={!isCompactViewport ? handleShare : undefined}
            onOpenPodcast={supportsPodcastFeeds && !isCompactViewport ? handleOpenPodcast : undefined}
          />
          {shareStatus && (
            <output aria-live="polite" className={cx(localStyles, 'sr-only')}>
              {shareStatus}
            </output>
          )}
        </div>
      </aside>
      {podcastModalOpen && (
        <Suspense fallback={null}>
          <LazySubscribePodcastModal
            open={true}
            onClose={() => {
              setPodcastModalOpen(false);
            }}
          />
        </Suspense>
      )}
      {shareRequest && archiveData && (
        <ShareInviteModal
          open={true}
          onClose={closeShareModal}
          mode="page"
          shareKind="episode"
          targetPath={shareRequest.targetPath}
          pageTitle={shareRequest.pageTitle}
          isLiving={shareRequest.isLiving}
          audioPreview={shareRequest.audioPreview}
        />
      )}
    </>
  );
};
