import type React from 'react';
import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { formatDurationSeconds } from '../../components/MediaPlayer.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { buildNarrativeAudioDownload } from '../../lib/narrativeAudioDownload.js';
import audioPluginStyles from '../narrativeAudioPlugin.module.css';
import {
  type ActiveNarrativeAudioTrack,
  resolveNarrativeAudioLabels,
  useNarrativeAudio,
} from './audioContext.js';
import localStyles from './NarrativeAudio.module.css';

/**
 * Optically centered Play / Pause SVG icon:
 * - Play polygon (`points="5,2.8 14,8 5,13.2"` in `0 0 16 16`) shifts +1.5 units (+16.67% of width 9)
 *   rightward from its rectangular bounding box (`3.5..12.5`) so its centroid `(8, 8)` sits dead-center.
 * - Pause bars (`x=4.25` and `x=9.25`, width `2.5`) sit geometrically centered at `8.0`.
 */
const TransportPlayPauseIcon: React.FC<{ readonly playing: boolean }> = ({ playing }) => (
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

const DownloadIcon: React.FC = () => (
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

function computeScrubSecondsFromPointer(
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

export const NarrativeAudioMarginBar: React.FC<{ readonly track: ActiveNarrativeAudioTrack }> = ({
  track,
}) => {
  const audio = useNarrativeAudio();
  const activePointerIdRef = useRef<number | null>(null);

  if (!audio) {
    return null;
  }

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
  const notesStartLabel = notesStart !== null ? formatDurationSeconds(notesStart) : null;
  const download = buildNarrativeAudioDownload(track);

  return (
    <div
      className={cx(
        audioPluginStyles,
        `narrative-audio-margin-bar print-hide ${inNotes ? 'is-notes' : 'is-story'}`
      )}
      data-testid="narrative-audio-margin-bar"
      role="region"
      aria-label={`Audio narration for ${track.narrativeTitle}`}
    >
      <button
        type="button"
        className={joinClasses(
          cx(audioPluginStyles, `narrative-audio-play-btn ${inNotes ? 'is-notes' : 'is-story'}`),
          cx(localStyles, 'tactile-btn')
        )}
        onClick={() => {
          audio.toggleTrack(track);
        }}
        aria-label={isPlayingThis ? `Pause ${track.narrativeTitle}` : `Listen to ${track.narrativeTitle}`}
        aria-pressed={isPlayingThis}
      >
        <TransportPlayPauseIcon playing={isPlayingThis} />
      </button>

      <div
        className={joinClasses(
          cx(audioPluginStyles, 'narrative-audio-bar-main'),
          cx(localStyles, 'margin-bar-main')
        )}
      >
        <div className={cx(audioPluginStyles, 'narrative-audio-bar-top')}>
          <span
            className={cx(
              audioPluginStyles,
              `narrative-audio-voice-label ${inNotes ? 'is-notes' : 'is-story'}`
            )}
          >
            {inNotes ? "Editor's Notes" : labels.marginLabel}
          </span>
          <span className={cx(audioPluginStyles, 'narrative-audio-time')}>
            {totalLabel ? `${currentLabel}\u00A0/\u00A0${totalLabel}` : currentLabel}
          </span>
        </div>

        <div
          className={cx(
            audioPluginStyles,
            totalSec <= 0 ? 'narrative-audio-scrub-wrap is-disabled' : 'narrative-audio-scrub-wrap'
          )}
          onPointerDown={(event) => {
            if (totalSec <= 0 || (event.pointerType === 'mouse' && event.button !== 0)) {
              return;
            }
            activePointerIdRef.current = event.pointerId;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            const targetSec = computeScrubSecondsFromPointer(event.currentTarget, event.clientX, totalSec);
            if (targetSec !== null) {
              audio.seekTrack(track, targetSec);
            }
          }}
          onPointerMove={(event) => {
            if (activePointerIdRef.current !== event.pointerId) {
              return;
            }
            const targetSec = computeScrubSecondsFromPointer(event.currentTarget, event.clientX, totalSec);
            if (targetSec !== null) {
              audio.seekTrack(track, targetSec);
            }
          }}
          onPointerUp={(event) => {
            if (activePointerIdRef.current === event.pointerId) {
              activePointerIdRef.current = null;
              if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
            }
          }}
          onPointerCancel={(event) => {
            if (activePointerIdRef.current === event.pointerId) {
              activePointerIdRef.current = null;
              if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
            }
          }}
        >
          <div className={cx(audioPluginStyles, 'narrative-audio-scrub-track')} aria-hidden="true">
            <div
              className={cx(audioPluginStyles, 'narrative-audio-scrub-bg-story')}
              style={{ width: `${splitPct}%` }}
            />
            {notesStart !== null && splitPct < 100 && (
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
            {notesStart !== null && splitPct < 100 && (
              <div
                className={cx(audioPluginStyles, 'narrative-audio-scrub-divider')}
                style={{ left: `${splitPct}%` }}
              />
            )}
          </div>
          <input
            type="range"
            min={0}
            max={totalSec > 0 ? totalSec : 100}
            step={1}
            value={Math.min(currentSec, totalSec > 0 ? totalSec : 100)}
            disabled={totalSec <= 0}
            className={cx(audioPluginStyles, 'narrative-audio-scrub-input')}
            aria-label={`Seek position for ${track.narrativeTitle}`}
            onChange={(event) => {
              audio.seekTrack(track, Number(event.target.value));
            }}
          />
        </div>
      </div>

      <div className={cx(audioPluginStyles, 'narrative-audio-bar-controls')}>
        <button
          type="button"
          className={joinClasses(
            cx(audioPluginStyles, 'narrative-audio-pill'),
            cx(localStyles, 'pill-control tactile-btn')
          )}
          onClick={() => {
            audio.cycleSpeed();
          }}
          aria-label={`Playback speed ${audio.playbackRate}x`}
        >
          {audio.playbackRate}×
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
              audio.seekTrack(track, inNotes ? 0 : notesStart, true);
            }}
          >
            {inNotes ? (
              labels.returnLabel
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
            aria-label={`Download ${download.formatLabel} for ${track.narrativeTitle}`}
          >
            <DownloadIcon />
            <span>
              <span className={cx(audioPluginStyles, 'narrative-audio-label-full')}>Download </span>
              {download.formatLabel}
            </span>
          </a>
        )}
      </div>
      {trackError && (
        <div
          className={cx(audioPluginStyles, 'narrative-audio-error')}
          role="alert"
          data-testid="narrative-audio-error"
        >
          {trackError}
        </div>
      )}
    </div>
  );
};

export const NarrativeAudioDock: React.FC = () => {
  const audio = useNarrativeAudio();
  const dockPointerIdRef = useRef<number | null>(null);

  if (!audio?.activeTrack) {
    return null;
  }

  const { activeTrack, isPlaying, playbackError, currentTime, duration, playbackRate } = audio;
  const labels = resolveNarrativeAudioLabels(activeTrack);
  const notesStart = activeTrack.editorNotesStart;
  const inNotes = notesStart !== null && currentTime >= notesStart;
  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const currentLabel = formatDurationSeconds(currentTime) ?? '0:00';
  const totalLabel = duration > 0 ? formatDurationSeconds(duration) : null;
  const download = buildNarrativeAudioDownload(activeTrack);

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
        <div
          className={joinClasses(
            cx(audioPluginStyles, 'narrative-audio-dock-progress-wrap'),
            cx(localStyles, 'dock-progress-compact')
          )}
          onPointerDown={(event) => {
            if (duration <= 0 || (event.pointerType === 'mouse' && event.button !== 0)) {
              return;
            }
            dockPointerIdRef.current = event.pointerId;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            const targetSec = computeScrubSecondsFromPointer(event.currentTarget, event.clientX, duration);
            if (targetSec !== null) {
              audio.seek(targetSec);
            }
          }}
          onPointerMove={(event) => {
            if (dockPointerIdRef.current !== event.pointerId) {
              return;
            }
            const targetSec = computeScrubSecondsFromPointer(event.currentTarget, event.clientX, duration);
            if (targetSec !== null) {
              audio.seek(targetSec);
            }
          }}
          onPointerUp={(event) => {
            if (dockPointerIdRef.current === event.pointerId) {
              dockPointerIdRef.current = null;
              if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
            }
          }}
          onPointerCancel={(event) => {
            if (dockPointerIdRef.current === event.pointerId) {
              dockPointerIdRef.current = null;
              if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
            }
          }}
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
            max={duration > 0 ? duration : 100}
            step={1}
            value={Math.min(currentTime, duration > 0 ? duration : 100)}
            disabled={duration <= 0}
            className={cx(audioPluginStyles, 'narrative-audio-scrub-input')}
            aria-label={`Seek active narration for ${activeTrack.narrativeTitle}`}
            onChange={(event) => {
              audio.seek(Number(event.target.value));
            }}
          />
        </div>

        <div
          className={joinClasses(
            cx(audioPluginStyles, 'narrative-audio-dock-inner'),
            cx(localStyles, 'dock-inner-safe')
          )}
        >
          <div className={cx(audioPluginStyles, 'narrative-audio-dock-meta')}>
            <span
              className={cx(
                audioPluginStyles,
                `narrative-audio-dock-badge ${inNotes ? 'is-notes' : 'is-story'}`
              )}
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
                {inNotes ? "Editor's Notes" : labels.dockLabel}
                {' · '}
                <span>{totalLabel ? `${currentLabel}\u00A0/\u00A0${totalLabel}` : currentLabel}</span>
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

          <div className={cx(audioPluginStyles, 'narrative-audio-dock-controls')}>
            <button
              type="button"
              className={joinClasses(
                cx(audioPluginStyles, 'narrative-audio-dock-btn narrative-audio-skip-btn'),
                cx(localStyles, 'dock-btn-control tactile-btn')
              )}
              onClick={() => {
                audio.skip(-15);
              }}
              aria-label="Rewind 15 seconds"
            >
              -15s
            </button>
            <button
              type="button"
              className={joinClasses(
                cx(audioPluginStyles, 'narrative-audio-dock-play'),
                cx(localStyles, 'tactile-btn')
              )}
              onClick={() => {
                audio.togglePlayPause();
              }}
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
                audio.skip(15);
              }}
              aria-label="Forward 15 seconds"
            >
              +15s
            </button>
            <button
              type="button"
              className={joinClasses(
                cx(audioPluginStyles, 'narrative-audio-dock-btn'),
                cx(localStyles, 'dock-btn-control tactile-btn')
              )}
              onClick={() => {
                audio.cycleSpeed();
              }}
              aria-label={`Playback speed ${playbackRate}x`}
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
                  audio.seek(inNotes ? 0 : notesStart);
                }}
              >
                {inNotes ? labels.returnLabel : 'Notes'}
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
                aria-label={`Download ${download.formatLabel} for ${activeTrack.narrativeTitle}`}
                title={`Download ${download.formatLabel}`}
              >
                <DownloadIcon />
              </a>
            )}
            <button
              type="button"
              className={joinClasses(
                cx(audioPluginStyles, 'narrative-audio-dock-dismiss'),
                cx(localStyles, 'dock-btn-control tactile-btn')
              )}
              onClick={() => {
                audio.dismiss();
              }}
              aria-label="Close audio player"
              title="Close audio player"
            >
              ×
            </button>
          </div>
        </div>
      </aside>
    </>
  );
};
