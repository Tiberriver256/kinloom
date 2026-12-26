import type React from 'react';
import { use, useContext, useState } from 'react';
import mediaTransportStyles from '../../components/mediaDownload.module.css';
import { ArchiveDataContext } from '../../context/archiveDataContextCore.js';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import audioPluginStyles from '../narrativeAudioPlugin.module.css';
import {
  type ActiveNarrativeAudioTrack,
  NarrativeAudioTimeContext,
  useNarrativeAudio,
} from './audioContext.js';
import localStyles from './NarrativeAudio.module.css';
import { NarrativeAudioModals, usePodcastFeedSupport } from './NarrativeAudioModals.js';
import {
  computeMarginTrackMetrics,
  MarginBarControls,
  MarginScrubBar,
  TransportPlayPauseIcon,
} from './narrativeAudioPlayerHelpers.js';
import { useAudioShareModal } from './useAudioShareModal.js';

export const DEFAULT_LISTEN_STEP_ID = 'kinloom-narrative-audio:listen-biography';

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
  const supportsPodcastFeeds = usePodcastFeedSupport(archiveData);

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

      <NarrativeAudioModals
        podcastModalOpen={podcastModalOpen}
        onClosePodcastModal={() => {
          setPodcastModalOpen(false);
        }}
        shareRequest={shareRequest}
        hasArchiveData={Boolean(archiveData)}
        onCloseShareModal={closeShareModal}
      />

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
