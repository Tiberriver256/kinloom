import type React from 'react';
import { Suspense, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { lazyImport } from '../../components/lazyImport.js';
import { ArchiveDataContext } from '../../context/archiveDataContextCore.js';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import audioPluginStyles from '../narrativeAudioPlugin.module.css';
import { type ActiveNarrativeAudioTrack, useNarrativeAudio } from './audioContext.js';
import localStyles from './NarrativeAudio.module.css';
import {
  computeDockTrackMetrics,
  computeMarginTrackMetrics,
  DockPlaybackControls,
  DockProgressScrubBar,
  DockTrackMeta,
  MarginBarControls,
  MarginScrubBar,
  TransportPlayPauseIcon,
} from './narrativeAudioPlayerHelpers.js';

const LazySubscribePodcastModal = lazyImport(async () => {
  const module = await import('../../components/SubscribePodcastModal.js');
  return { default: module.SubscribePodcastModal };
});

const DEFAULT_LISTEN_STEP_ID = 'kinloom-narrative-audio:listen-biography';

export const NarrativeAudioMarginBar: React.FC<{
  readonly track: ActiveNarrativeAudioTrack;
  readonly onboardingStepId?: string | undefined;
}> = ({ track, onboardingStepId = DEFAULT_LISTEN_STEP_ID }) => {
  const audio = useNarrativeAudio();
  const onboarding = useOptionalOnboarding();
  const archiveData = useContext(ArchiveDataContext);
  const [podcastModalOpen, setPodcastModalOpen] = useState(false);
  if (!audio) {
    return null;
  }

  const supportsPodcastFeeds = Boolean(archiveData?.dataSource.getPodcastToken);
  const metrics = computeMarginTrackMetrics(audio, track);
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
          cx(audioPluginStyles, 'narrative-audio-bar-main'),
          cx(localStyles, 'margin-bar-main')
        )}
      >
        <div className={cx(audioPluginStyles, 'narrative-audio-bar-top')}>
          <span className={cx(audioPluginStyles, `narrative-audio-voice-label ${modeClass}`)}>
            {metrics.inNotes ? "Editor's Notes" : metrics.labels.marginLabel}
          </span>
          <span className={cx(audioPluginStyles, 'narrative-audio-time')}>{metrics.timeDisplay}</span>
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
        playbackRate={audio.playbackRate}
        notesStart={metrics.notesStart}
        notesStartLabel={metrics.notesStartLabel}
        inNotes={metrics.inNotes}
        returnLabel={metrics.labels.returnLabel}
        download={metrics.download}
        onCycleSpeed={() => {
          audio.cycleSpeed();
        }}
        onJumpNotes={(targetSec) => {
          onboarding?.completeStep(onboardingStepId);
          audio.seekTrack(track, targetSec, true);
        }}
        onOpenPodcast={
          supportsPodcastFeeds
            ? () => {
                setPodcastModalOpen(true);
              }
            : undefined
        }
      />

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

      {metrics.trackError && (
        <div
          className={cx(audioPluginStyles, 'narrative-audio-error')}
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
  const dockRef = useRef<HTMLElement | null>(null);
  const hasActiveTrack = Boolean(audio?.activeTrack);
  const supportsPodcastFeeds = Boolean(archiveData?.dataSource.getPodcastToken);
  const isCompactViewport = useSyncExternalStore(
    subscribeCompactDockViewport,
    getCompactDockViewportSnapshot,
    getCompactDockViewportServerSnapshot
  );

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

  if (!audio?.activeTrack) {
    return null;
  }

  const metrics = computeDockTrackMetrics(audio, audio.activeTrack);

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
        <DockProgressScrubBar
          trackTitle={metrics.activeTrack.narrativeTitle}
          currentTime={metrics.currentTime}
          duration={metrics.duration}
          pct={metrics.pct}
          inNotes={metrics.inNotes}
          onSeek={(targetSec) => {
            audio.seek(targetSec);
          }}
        />

        <div
          className={joinClasses(
            cx(audioPluginStyles, 'narrative-audio-dock-inner'),
            cx(localStyles, 'dock-inner-safe')
          )}
        >
          <DockTrackMeta
            activeTrack={metrics.activeTrack}
            inNotes={metrics.inNotes}
            dockLabel={metrics.labels.dockLabel}
            timeDisplay={metrics.timeDisplay}
            playbackError={metrics.playbackError}
          />

          <DockPlaybackControls
            trackTitle={metrics.activeTrack.narrativeTitle}
            isPlaying={metrics.isPlaying}
            playbackRate={metrics.playbackRate}
            notesStart={metrics.notesStart}
            inNotes={metrics.inNotes}
            returnLabel={metrics.labels.returnLabel}
            download={metrics.download}
            onSkip={(delta) => {
              audio.skip(delta);
            }}
            onTogglePlayPause={() => {
              if (!metrics.isPlaying) {
                onboarding?.completeStep(onboardingStepId);
              }
              audio.togglePlayPause();
            }}
            onCycleSpeed={() => {
              audio.cycleSpeed();
            }}
            onSeek={(targetSec) => {
              audio.seek(targetSec);
            }}
            onDismiss={() => {
              audio.dismiss();
            }}
            onOpenPodcast={
              supportsPodcastFeeds && !isCompactViewport
                ? () => {
                    setPodcastModalOpen(true);
                  }
                : undefined
            }
          />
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
    </>
  );
};
