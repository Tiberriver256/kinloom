import type React from 'react';
import { useEffect, useState } from 'react';
import { cx } from '../lib/cx.js';
import styles from './ArchiveLoadingState.module.css';

export const LOADING_REVEAL_DELAY_MS = 120;
export const LOADING_LINE_INTERVAL_MS = 1800;

export const ARCHIVAL_LOADING_LINES = [
  'Opening the family ledger…',
  'Dusting off the census rolls…',
  'Tracing the family branches…',
  'Unfolding the archival maps…',
  'Pulling portraits from the cedar chest…',
  'Arranging the family albums…',
] as const;

const SKELETON_CARD_KEYS = ['a', 'b', 'c'] as const;

type LoadingPhase = { readonly kind: 'pending' } | { readonly kind: 'revealed'; readonly lineIndex: number };

const KinloomLoomEmblem: React.FC = () => (
  <svg
    viewBox="0 0 24 24"
    width="24"
    height="24"
    fill="none"
    aria-hidden="true"
    focusable="false"
    className={cx(styles, 'archive-loading-loom')}
  >
    <path className={cx(styles, 'loom-thread loom-warp-a')} d="M8 2.5V13.5M8 18.5V21.5" pathLength={1} />
    <path className={cx(styles, 'loom-thread loom-warp-b')} d="M16 2.5V5.5M16 10.5V21.5" pathLength={1} />
    <path className={cx(styles, 'loom-thread loom-weft-a')} d="M2.5 8H5.5M10.5 8H21.5" pathLength={1} />
    <path className={cx(styles, 'loom-thread loom-weft-b')} d="M2.5 16H13.5M18.5 16H21.5" pathLength={1} />
  </svg>
);

export const ArchiveLoadingState: React.FC = () => {
  const [phase, setPhase] = useState<LoadingPhase>({ kind: 'pending' });

  useEffect(() => {
    if (phase.kind !== 'pending') {
      return;
    }
    const revealId = window.setTimeout(() => {
      setPhase({ kind: 'revealed', lineIndex: 0 });
    }, LOADING_REVEAL_DELAY_MS);
    return (): void => {
      window.clearTimeout(revealId);
    };
  }, [phase.kind]);

  useEffect(() => {
    if (phase.kind !== 'revealed') {
      return;
    }
    const rotationId = window.setInterval(() => {
      setPhase((current) =>
        current.kind === 'revealed'
          ? {
              kind: 'revealed',
              lineIndex: (current.lineIndex + 1) % ARCHIVAL_LOADING_LINES.length,
            }
          : current
      );
    }, LOADING_LINE_INTERVAL_MS);
    return (): void => {
      window.clearInterval(rotationId);
    };
  }, [phase.kind]);

  const isRevealed = phase.kind === 'revealed';
  const currentLine =
    phase.kind === 'revealed'
      ? (ARCHIVAL_LOADING_LINES[phase.lineIndex] ?? ARCHIVAL_LOADING_LINES[0])
      : ARCHIVAL_LOADING_LINES[0];

  return (
    <div
      className={cx(styles, `archive-loading-state${isRevealed ? ' is-revealed' : ''}`)}
      data-testid="archive-loading-state"
      data-revealed={isRevealed ? 'true' : 'false'}
      aria-busy="true"
    >
      <output aria-live="polite" aria-atomic="true" className="visually-hidden">
        {isRevealed ? 'Loading family archive…' : ''}
      </output>

      <div className={cx(styles, 'archive-loading-content')}>
        <div className={cx(styles, 'archive-loading-header')}>
          <KinloomLoomEmblem />
          <p className={cx(styles, 'archive-loading-line')} data-testid="archive-loading-line">
            {currentLine}
          </p>
        </div>

        <div className={cx(styles, 'archive-loading-skeleton')} aria-hidden="true">
          <div className={cx(styles, 'archive-loading-filter-bar')}>
            <span
              className={cx(
                styles,
                'archive-loading-pill archive-loading-pill-search archive-loading-shimmer'
              )}
            />
            <span
              className={cx(styles, 'archive-loading-pill archive-loading-pill-view archive-loading-shimmer')}
            />
            <span
              className={cx(
                styles,
                'archive-loading-pill archive-loading-pill-filter archive-loading-shimmer'
              )}
            />
          </div>

          <div className={cx(styles, 'archive-loading-era-heading archive-loading-shimmer')} />

          <div className={cx(styles, 'archive-loading-grid')}>
            {SKELETON_CARD_KEYS.map((key) => (
              <div key={key} className={cx(styles, 'archive-loading-card')}>
                <div className={cx(styles, 'archive-loading-portrait-frame')}>
                  <div className={cx(styles, 'archive-loading-portrait-fill archive-loading-shimmer')} />
                </div>
                <div className={cx(styles, 'archive-loading-card-body')}>
                  <div className={cx(styles, 'archive-loading-text-title archive-loading-shimmer')} />
                  <div className={cx(styles, 'archive-loading-text-meta archive-loading-shimmer')} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
