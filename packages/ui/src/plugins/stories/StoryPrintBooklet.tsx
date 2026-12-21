import type { SpecialtyStory, StoryCitation } from '@kinloom/core';
import type React from 'react';
import { useMemo } from 'react';
import { cx } from '../../lib/cx.js';
import { formatStoryDurationLabel, projectMapStops } from '../../lib/storiesModel.js';
import styles from './Stories.module.css';
import { BeatCitationPills, StoryReadingProse } from './StoryPlayerShared.js';
import { formatStoryMediaAlt } from './storyDraftHelpers.js';

const StoryPrintMedia: React.FC<{
  readonly media?: { readonly asset: string; readonly alt: string } | undefined;
  readonly caption: string;
}> = ({ media, caption }) => {
  const trimmedCaption = caption.trim();
  if (media) {
    return (
      <figure className={cx(styles, 'story-print-figure')}>
        <img
          src={media.asset}
          alt={formatStoryMediaAlt(media.alt, trimmedCaption || undefined)}
          className={cx(styles, 'story-print-media')}
        />
        {trimmedCaption ? (
          <figcaption className={cx(styles, 'story-print-caption')}>{trimmedCaption}</figcaption>
        ) : null}
      </figure>
    );
  }
  if (!trimmedCaption) {
    return null;
  }
  return <p className={cx(styles, 'story-print-caption')}>{trimmedCaption}</p>;
};

export const StoryPrintBooklet: React.FC<{
  readonly story: SpecialtyStory;
  readonly citationsById: ReadonlyMap<string, StoryCitation>;
}> = ({ story, citationsById }) => {
  const mapProjected = useMemo(
    () => (story.format === 'map' ? projectMapStops(story.beats, 640, 360, 56) : []),
    [story]
  );

  if (story.format === 'documentary') {
    return (
      <div
        className={cx(styles, 'story-print-booklet')}
        aria-hidden="true"
        data-story-print-booklet="documentary"
      >
        {story.beats.map((beat, idx) => {
          const metaText = [beat.dateLabel, beat.placeLabel, formatStoryDurationLabel(beat.durationMs)]
            .filter(Boolean)
            .join(' · ');
          return (
            <article key={beat.id} className={cx(styles, 'story-print-beat')}>
              <div className={cx(styles, 'story-print-beat-header')}>
                <span className={cx(styles, 'story-format-badge')}>
                  Beat {idx + 1}&nbsp;/&nbsp;{story.beats.length}
                </span>
                {metaText ? <span className={cx(styles, 'story-meta')}>{metaText}</span> : null}
              </div>
              <h2 className={cx(styles, 'story-print-beat-title')}>{beat.title}</h2>
              <StoryPrintMedia media={beat.media} caption={beat.caption} />
              <StoryReadingProse text={beat.narration} />
              <BeatCitationPills citationIds={beat.citationIds} citationsById={citationsById} />
            </article>
          );
        })}
      </div>
    );
  }

  if (story.format === 'scroll') {
    return (
      <div className={cx(styles, 'story-print-booklet')} aria-hidden="true" data-story-print-booklet="scroll">
        {story.beats.map((beat, idx) => {
          const metaText = [beat.dateLabel, beat.placeLabel].filter(Boolean).join(' · ');
          return (
            <article key={beat.id} className={cx(styles, 'story-print-beat')}>
              <div className={cx(styles, 'story-print-beat-header')}>
                <span className={cx(styles, 'story-format-badge')}>
                  Chapter {idx + 1}&nbsp;/&nbsp;{story.beats.length}
                </span>
                {metaText ? <span className={cx(styles, 'story-meta')}>{metaText}</span> : null}
              </div>
              <h2 className={cx(styles, 'story-print-beat-title')}>{beat.title}</h2>
              <StoryPrintMedia media={beat.media} caption={beat.caption} />
              <StoryReadingProse text={beat.body} />
              {beat.pullQuote ? (
                <blockquote className={cx(styles, 'scroll-pullquote')}>{beat.pullQuote}</blockquote>
              ) : null}
              <BeatCitationPills citationIds={beat.citationIds} citationsById={citationsById} />
            </article>
          );
        })}
      </div>
    );
  }

  const pathPoints = mapProjected.map((p) => `${p.x},${p.y}`).join(' ');

  return (
    <div className={cx(styles, 'story-print-booklet')} aria-hidden="true" data-story-print-booklet="map">
      <figure className={cx(styles, 'story-print-map-figure')}>
        <svg
          viewBox="0 0 640 360"
          role="img"
          aria-label={`Chronological route map for ${story.title}`}
          className={cx(styles, 'map-svg')}
        >
          {mapProjected.length > 1 ? (
            <polyline points={pathPoints} className={cx(styles, 'map-route-line')} />
          ) : null}
          {mapProjected.map((pt) => {
            const alignLeftOfPin = pt.x > 320;
            const labelX = alignLeftOfPin ? pt.x - 14 : pt.x + 14;
            const labelY = pt.y < 36 ? pt.y + 18 : pt.y + 4;
            return (
              <g key={pt.stop.id}>
                <circle cx={pt.x} cy={pt.y} r={7} className={cx(styles, 'map-stop-pin')} />
                <text
                  x={labelX}
                  y={labelY}
                  textAnchor={alignLeftOfPin ? 'end' : 'start'}
                  className={cx(styles, 'map-stop-label')}
                >
                  {pt.stop.year} · {pt.stop.placeLabel}
                </text>
              </g>
            );
          })}
        </svg>
      </figure>

      {story.beats.map((stop, idx) => (
        <article key={stop.id} className={cx(styles, 'story-print-beat')}>
          <div className={cx(styles, 'story-print-beat-header')}>
            <span className={cx(styles, 'story-format-badge')}>
              Stop {idx + 1}&nbsp;/&nbsp;{story.beats.length} · {stop.date}
            </span>
            <span className={cx(styles, 'story-meta')}>
              {stop.placeLabel} ({stop.coordinates.lat.toFixed(3)}, {stop.coordinates.lng.toFixed(3)})
            </span>
          </div>
          <h2 className={cx(styles, 'story-print-beat-title')}>{stop.title}</h2>
          <StoryPrintMedia media={stop.media} caption={stop.caption} />
          <StoryReadingProse text={stop.narrative} />
          <BeatCitationPills citationIds={stop.citationIds} citationsById={citationsById} />
        </article>
      ))}
    </div>
  );
};
