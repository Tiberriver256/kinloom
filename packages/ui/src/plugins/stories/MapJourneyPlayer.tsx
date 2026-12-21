import type { MapStory, StoryCitation } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { cx } from '../../lib/cx.js';
import { clampBeatIndex, projectMapStops } from '../../lib/storiesModel.js';
import styles from './Stories.module.css';
import {
  BeatCitationPills,
  isEditableEventTarget,
  StoryReadingProse,
  useStoryUrlSync,
} from './StoryPlayerShared.js';
import { formatStoryMediaAlt } from './storyDraftHelpers.js';

export const MapJourneyPlayer: React.FC<{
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
