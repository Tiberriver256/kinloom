import type { ScrollStory, StoryCitation } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cx, joinClasses } from '../../lib/cx.js';
import { clampBeatIndex } from '../../lib/storiesModel.js';
import styles from './Stories.module.css';
import { BeatCitationPills, StoryReadingProse, useStoryUrlSync } from './StoryPlayerShared.js';
import { formatStoryMediaAlt } from './storyDraftHelpers.js';

export const ScrollStoryPlayer: React.FC<{
  readonly story: ScrollStory;
  readonly citationsById: ReadonlyMap<string, StoryCitation>;
}> = ({ story, citationsById }) => {
  const beatRefs = useRef<Array<HTMLElement | null>>([]);
  const hasScrolledRef = useRef(false);

  const applyChapterFromUrl = useCallback(
    (nextIndex: number) => {
      const clamped = clampBeatIndex(nextIndex, story.beats.length);
      initialIndexRef.current = clamped;
      setActiveIndex(clamped);
      beatRefs.current[clamped]?.scrollIntoView?.({ block: 'nearest' });
    },
    [story.beats.length]
  );

  const { initialIndex, commitIndexToUrl } = useStoryUrlSync('beat', story.beats.length, applyChapterFromUrl);
  const initialIndexRef = useRef(initialIndex);
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const activeBeat = story.beats[activeIndex] ?? story.beats[0];

  const selectChapter = useCallback(
    (nextIndex: number) => {
      const clamped = clampBeatIndex(nextIndex, story.beats.length);
      setActiveIndex(clamped);
      commitIndexToUrl(clamped);
    },
    [story.beats.length, commitIndexToUrl]
  );

  useEffect(() => {
    if (initialIndexRef.current > 0) {
      beatRefs.current[initialIndexRef.current]?.scrollIntoView?.({ block: 'nearest' });
    }
  }, []);

  useEffect(() => {
    hasScrolledRef.current = false;
    const onScroll = (): void => {
      if (window.scrollY > 12) {
        hasScrolledRef.current = true;
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return (): void => {
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const intersectingIndices: number[] = [];
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const idxAttr = entry.target.getAttribute('data-beat-index');
            const parsed = idxAttr ? Number.parseInt(idxAttr, 10) : Number.NaN;
            if (!Number.isNaN(parsed)) {
              intersectingIndices.push(clampBeatIndex(parsed, story.beats.length));
            }
          }
        }
        if (intersectingIndices.length === 0) {
          return;
        }
        // When multiple chapters are simultaneously visible on initial desktop load (scrollY === 0),
        // preserve a deep-linked chapter or keep the topmost intersecting chapter active.
        if (!hasScrolledRef.current && typeof window !== 'undefined' && window.scrollY <= 12) {
          if (initialIndexRef.current > 0) {
            return;
          }
          if (intersectingIndices.includes(0)) {
            selectChapter(0);
            return;
          }
        }
        selectChapter(intersectingIndices[intersectingIndices.length - 1] ?? 0);
      },
      { threshold: 0.5 }
    );
    for (const el of beatRefs.current) {
      if (el) {
        observer.observe(el);
      }
    }
    return (): void => {
      observer.disconnect();
    };
  }, [story.beats.length, selectChapter]);

  if (!activeBeat) {
    return null;
  }

  return (
    <div className={cx(styles, 'scroll-layout')}>
      <div className={cx(styles, 'scroll-column')}>
        {story.beats.map((beat, idx) => {
          const isActive = idx === activeIndex;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard users activate the Focus button inside the card header
            <article
              key={beat.id}
              ref={(el) => {
                beatRefs.current[idx] = el;
              }}
              data-beat-index={idx}
              aria-current={isActive ? 'step' : undefined}
              onClick={() => selectChapter(idx)}
              className={cx(
                styles,
                isActive ? 'scroll-beat-card scroll-beat-card-active' : 'scroll-beat-card'
              )}
            >
              <div className={cx(styles, 'story-card-top')}>
                <span className={cx(styles, 'story-meta')}>
                  {[`Chapter ${idx + 1}\u00A0/\u00A0${story.beats.length}`, beat.dateLabel, beat.placeLabel]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    selectChapter(idx);
                  }}
                  onFocus={() => selectChapter(idx)}
                  aria-pressed={isActive}
                  className={joinClasses(cx(styles, 'player-btn scroll-focus-btn'), 'print-hide')}
                >
                  {isActive ? 'Viewing' : 'Show'}
                </button>
              </div>
              <h2 className={cx(styles, 'doc-stage-beat-title')}>{beat.title}</h2>
              <StoryReadingProse text={beat.body} />
              {beat.pullQuote ? (
                <blockquote className={cx(styles, 'scroll-pullquote')}>{beat.pullQuote}</blockquote>
              ) : null}
              <BeatCitationPills citationIds={beat.citationIds} citationsById={citationsById} />
            </article>
          );
        })}
      </div>

      <aside className={cx(styles, 'scroll-sticky-stage')} aria-label="Synchronized visual stage">
        <span className={cx(styles, 'story-format-badge')}>
          Active Chapter · {activeIndex + 1}&nbsp;/&nbsp;{story.beats.length}
        </span>
        {activeBeat.media ? (
          <img
            src={activeBeat.media.asset}
            alt={formatStoryMediaAlt(activeBeat.media.alt, activeBeat.caption)}
            className={cx(styles, 'doc-stage-media')}
          />
        ) : null}
        <h3 className={cx(styles, 'story-card-title')}>{activeBeat.title}</h3>
        <div className={cx(styles, 'doc-caption-bar')}>{activeBeat.caption}</div>
      </aside>
    </div>
  );
};
