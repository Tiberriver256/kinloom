import type React from 'react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArchiveDataContext } from '../../context/archiveDataContextCore.js';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { buildNarrativeAudioDownload } from '../../lib/narrativeAudioDownload.js';
import audioPluginStyles from '../narrativeAudioPlugin.module.css';
import { resolveNarrativeAudioLabels, useNarrativeAudio } from './audioContext.js';
import localStyles from './NarrativeAudio.module.css';
import { DEFAULT_LISTEN_STEP_ID } from './NarrativeAudioMarginBar.js';
import { NarrativeAudioModals, usePodcastFeedSupport } from './NarrativeAudioModals.js';
import {
  DockLiveProgressScrubBar,
  DockPlaybackControls,
  DockTrackMeta,
} from './narrativeAudioPlayerHelpers.js';
import { useAudioShareModal } from './useAudioShareModal.js';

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
  const supportsPodcastFeeds = usePodcastFeedSupport(archiveData);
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

  const handleClosePodcast = useCallback(() => {
    setPodcastModalOpen(false);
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
      <NarrativeAudioModals
        podcastModalOpen={podcastModalOpen}
        onClosePodcastModal={handleClosePodcast}
        shareRequest={shareRequest}
        hasArchiveData={Boolean(archiveData)}
        onCloseShareModal={closeShareModal}
      />
    </>
  );
};
