import type { StoryCitation } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { cx } from '../../lib/cx.js';
import { buildStoryIndexSearchParams, clampBeatIndex, parseStoryIndexParam } from '../../lib/storiesModel.js';
import styles from './Stories.module.css';
import { splitStoryProseParagraphs } from './storyDraftHelpers.js';

export function isEditableEventTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

export const StoryReadingProse: React.FC<{ readonly text: string }> = ({ text }) => {
  const keyedParagraphs = useMemo(() => {
    const counts = new Map<string, number>();
    return splitStoryProseParagraphs(text).map((paragraph) => {
      const seen = (counts.get(paragraph) ?? 0) + 1;
      counts.set(paragraph, seen);
      return { id: `${paragraph.slice(0, 32)}-${seen}`, paragraph };
    });
  }, [text]);

  if (keyedParagraphs.length === 0) {
    return null;
  }
  return (
    <div className={cx(styles, 'story-reading-prose')}>
      {keyedParagraphs.map((item) => (
        <p key={item.id} className={cx(styles, 'story-reading-paragraph')}>
          {item.paragraph}
        </p>
      ))}
    </div>
  );
};

export const BeatCitationPills: React.FC<{
  readonly citationIds: readonly string[];
  readonly citationsById: ReadonlyMap<string, StoryCitation>;
}> = ({ citationIds, citationsById }) => {
  const resolved = citationIds
    .map((id) => citationsById.get(id))
    .filter((c): c is StoryCitation => c !== undefined);
  if (resolved.length === 0) {
    return null;
  }
  return (
    <div className={cx(styles, 'beat-citation-row')}>
      {resolved.map((c) => (
        <span key={c.id} className={cx(styles, 'beat-citation-pill')}>
          {c.label}
        </span>
      ))}
    </div>
  );
};

export const StoryCitationsFooter: React.FC<{ readonly citations: readonly StoryCitation[] }> = ({
  citations,
}) => {
  if (citations.length === 0) {
    return null;
  }
  return (
    <section className={cx(styles, 'citations-panel')} aria-labelledby="story-citations-heading">
      <h2 id="story-citations-heading" className={cx(styles, 'citations-heading')}>
        Sources &amp; Citations
      </h2>
      <ol className={cx(styles, 'citations-list')}>
        {citations.map((c) => (
          <li key={c.id}>
            <strong>{c.label}</strong>
            {c.detail ? ` — ${c.detail}` : ''}
            {c.url ? (
              <>
                {' '}
                <a
                  href={c.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cx(styles, 'citation-link')}
                >
                  View source
                </a>
              </>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
};

export function useStoryUrlSync(
  paramName: 'beat' | 'stop',
  totalCount: number,
  onExternalIndexChange: (nextIndex: number) => void
): {
  readonly initialIndex: number;
  readonly commitIndexToUrl: (nextIndex: number) => void;
} {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawParam = searchParams.get(paramName);
  const initialIndexRef = useRef<number>(parseStoryIndexParam(rawParam, totalCount));
  const lastObservedParamRef = useRef<string | null>(rawParam);

  const commitIndexToUrl = useCallback(
    (nextIndex: number): void => {
      const clamped = clampBeatIndex(nextIndex, totalCount);
      const expected = clamped > 0 ? String(clamped + 1) : null;
      lastObservedParamRef.current = expected;
      setSearchParams(
        (prev) => {
          if (prev.get(paramName) === expected) {
            return prev;
          }
          return buildStoryIndexSearchParams(prev, paramName, clamped);
        },
        { replace: true }
      );
    },
    [paramName, totalCount, setSearchParams]
  );

  useEffect(() => {
    if (rawParam === lastObservedParamRef.current) {
      return;
    }
    lastObservedParamRef.current = rawParam;
    onExternalIndexChange(parseStoryIndexParam(rawParam, totalCount));
  }, [rawParam, totalCount, onExternalIndexChange]);

  return {
    initialIndex: initialIndexRef.current,
    commitIndexToUrl,
  };
}
