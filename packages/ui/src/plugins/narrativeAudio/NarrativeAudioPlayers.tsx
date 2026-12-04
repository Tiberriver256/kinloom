import type React from 'react';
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

export const NarrativeAudioMarginBar: React.FC<{ readonly track: ActiveNarrativeAudioTrack }> = ({
  track,
}) => {
  const audio = useNarrativeAudio();
  if (!audio) {
    return null;
  }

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
          cx(audioPluginStyles, `narrative-audio-play-btn ${modeClass}`),
          cx(localStyles, 'tactile-btn')
        )}
        onClick={() => {
          audio.toggleTrack(track);
        }}
        aria-label={
          metrics.isPlayingThis ? `Pause ${track.narrativeTitle}` : `Listen to ${track.narrativeTitle}`
        }
        aria-pressed={metrics.isPlayingThis}
      >
        <TransportPlayPauseIcon playing={metrics.isPlayingThis} />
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
          audio.seekTrack(track, targetSec, true);
        }}
      />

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

export const NarrativeAudioDock: React.FC = () => {
  const audio = useNarrativeAudio();
  if (!audio?.activeTrack) {
    return null;
  }

  const metrics = computeDockTrackMetrics(audio, audio.activeTrack);

  return (
    <>
      <div className={cx(localStyles, 'dock-page-clearance')} aria-hidden="true" />
      <aside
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
          />
        </div>
      </aside>
    </>
  );
};
