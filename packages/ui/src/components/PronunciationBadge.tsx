import type { PronunciationCoverage } from '@kinloom/core';
import type React from 'react';
import { useId, useState } from 'react';
import { cx } from '../lib/cx.js';
import pronunciationBadgeStyles from './PronunciationBadge.module.css';
import { PronunciationDetailsPanel } from './pronunciation/PronunciationDetailsPanel.js';
import {
  derivePronunciationViewModel,
  hasPronunciationContent,
  isEnglishPronunciationLanguage,
  type PronunciationBadgeData,
} from './pronunciation/pronunciationBadgeHelpers.js';
import { usePronunciationPlayback } from './pronunciation/usePronunciationPlayback.js';

export type { PronunciationBadgeData };
export { hasPronunciationContent, isEnglishPronunciationLanguage };

export interface PronunciationBadgeProps {
  pronunciation?: PronunciationBadgeData | null | undefined;
  label: string;
  /** Optional prefix when the guide applies to a specific name part (e.g. "Surname"). */
  prefix?: string | undefined;
  /** Coverage metadata from `resolvePersonPronunciation`. Omit or `'full'` for clean full-name display. */
  coverage?: PronunciationCoverage | undefined;
  /** Specific name part matched when coverage is not `'full'` (e.g. surname). */
  matchedPart?: string | undefined;
  baseUrl?: string | undefined;
  compact?: boolean | undefined;
  /** Render only the play button (hides inline phonetic/IPA/language text for quiet prose reading). */
  iconOnly?: boolean | undefined;
  className?: string | undefined;
}

/**
 * Optical centering for a triangular play glyph inside a 24x24 circular button:
 * A 12-unit wide triangle geometrically centered on [6, 18] has its centroid at x = 10.
 * Shifting rightward by +16.67% of width (+2 units -> [8, 20]) places the centroid
 * at ((8 + 20 + 8) / 3, (5 + 12 + 19) / 3) = (12, 12), matching the circle's visual center.
 */
export const OPTICAL_PLAY_TRIANGLE_POINTS = '8 5 20 12 8 19';

const PronunciationPlayButton: React.FC<{
  readonly label: string;
  readonly compact: boolean;
  readonly playing: boolean;
  readonly onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}> = ({ label, compact, playing, onClick }) => (
  <button
    type="button"
    className={cx(
      pronunciationBadgeStyles,
      `pronunciation-play-btn print-hide${playing ? ' is-playing' : ''}`
    )}
    aria-label={`Listen to pronunciation of ${label}`}
    aria-pressed={playing}
    title={playing ? `Stop pronunciation of ${label}` : `Listen to pronunciation of ${label}`}
    onClick={onClick}
  >
    <svg
      width={compact ? 11 : 12}
      height={compact ? 11 : 12}
      viewBox="0 0 24 24"
      fill="none"
      style={{ display: 'block' }}
      aria-hidden="true"
    >
      {playing ? (
        <rect x="7.5" y="7.5" width="9" height="9" rx="1.2" fill="currentColor" />
      ) : (
        <polygon
          points={OPTICAL_PLAY_TRIANGLE_POINTS}
          fill="currentColor"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      )}
    </svg>
  </button>
);

const PronunciationInlineMeta: React.FC<{
  readonly effectivePrefix: string | undefined;
  readonly prefixTitle: string | undefined;
  readonly primaryGuide: string;
  readonly secondaryIpa: string;
  readonly language: string;
}> = ({ effectivePrefix, prefixTitle, primaryGuide, secondaryIpa, language }) => (
  <>
    {effectivePrefix && (
      <span className={cx(pronunciationBadgeStyles, 'pronunciation-prefix')} title={prefixTitle}>
        {effectivePrefix}:
      </span>
    )}
    {primaryGuide && (
      <span
        className={cx(pronunciationBadgeStyles, 'pronunciation-guide')}
        translate="no"
        title={secondaryIpa ? `IPA: ${secondaryIpa}` : undefined}
      >
        {primaryGuide}
      </span>
    )}
    {language && (
      <span
        className={cx(pronunciationBadgeStyles, 'pronunciation-lang')}
        translate="no"
        title={`Language: ${language}`}
      >
        {language}
      </span>
    )}
  </>
);

export const PronunciationBadge: React.FC<PronunciationBadgeProps> = ({
  pronunciation,
  label,
  prefix,
  coverage,
  matchedPart,
  baseUrl,
  compact = false,
  iconOnly = false,
  className,
}) => {
  const [interactionState, setInteractionState] = useState<{
    pronunciation: PronunciationBadgeData | null | undefined;
    selectedVariantIdx: number | null;
    detailsOpen: boolean;
  }>({
    pronunciation,
    selectedVariantIdx: null,
    detailsOpen: false,
  });
  const isCurrentPronunciation = interactionState.pronunciation === pronunciation;
  const selectedVariantIdx = isCurrentPronunciation ? interactionState.selectedVariantIdx : null;
  const detailsOpen = isCurrentPronunciation ? interactionState.detailsOpen : false;
  const detailsId = useId();

  const preliminary = derivePronunciationViewModel({
    pronunciation,
    selectedVariantIdx,
    detailsOpen,
    playing: false,
    compact,
    iconOnly,
    prefix,
    coverage,
    matchedPart,
    className,
  });

  const { playing, handleTogglePlay } = usePronunciationPlayback({
    activeEntry: preliminary.activeEntry,
    effectiveVariantIdx: preliminary.effectiveVariantIdx,
    pronunciation,
    baseUrl,
    label,
  });

  if (!pronunciation || !hasPronunciationContent(pronunciation) || !preliminary.activeEntry) {
    return null;
  }

  const vm = playing
    ? derivePronunciationViewModel({
        pronunciation,
        selectedVariantIdx,
        detailsOpen,
        playing: true,
        compact,
        iconOnly,
        prefix,
        coverage,
        matchedPart,
        className,
      })
    : preliminary;

  return (
    <span className={cx(pronunciationBadgeStyles, vm.rootClassName)} data-coverage={coverage ?? undefined}>
      <span className={cx(pronunciationBadgeStyles, 'pronunciation-primary-row')}>
        <PronunciationPlayButton
          label={label}
          compact={compact}
          playing={playing}
          onClick={handleTogglePlay}
        />
        {!iconOnly && (
          <PronunciationInlineMeta
            effectivePrefix={vm.effectivePrefix}
            prefixTitle={vm.prefixTitle}
            primaryGuide={vm.primaryGuide}
            secondaryIpa={vm.secondaryIpa}
            language={vm.language}
          />
        )}
        {vm.hasDetails && (
          <button
            type="button"
            className={cx(
              pronunciationBadgeStyles,
              `pronunciation-details-toggle print-hide${detailsOpen ? ' is-open' : ''}`
            )}
            aria-label="Pronunciation details"
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            onClick={(e) => {
              e.stopPropagation();
              setInteractionState((prev) => ({
                pronunciation,
                selectedVariantIdx: prev.pronunciation === pronunciation ? prev.selectedVariantIdx : null,
                detailsOpen: prev.pronunciation === pronunciation ? !prev.detailsOpen : true,
              }));
            }}
          >
            <span className={cx(pronunciationBadgeStyles, 'pronunciation-details-label')}>
              <span className={cx(pronunciationBadgeStyles, 'pronunciation-details-label-prefix')}>
                Pronunciation{' '}
              </span>
              <span className={cx(pronunciationBadgeStyles, 'pronunciation-details-label-short')}>
                details
              </span>
            </span>
            <span
              className={cx(pronunciationBadgeStyles, 'pronunciation-details-chevron')}
              aria-hidden="true"
            >
              {detailsOpen ? '▾' : '▸'}
            </span>
          </button>
        )}
      </span>

      {vm.hasDetails && (
        <PronunciationDetailsPanel
          detailsId={detailsId}
          detailsOpen={detailsOpen}
          secondaryIpa={vm.secondaryIpa}
          note={vm.note}
          sourceLabel={vm.sourceLabel}
          safeSourceUrl={vm.safeSourceUrl}
          variants={vm.variants}
          effectiveVariantIdx={vm.effectiveVariantIdx}
          primaryVariantLabel={vm.primaryVariantLabel}
          onSelectVariant={(nextIdx) => {
            setInteractionState((prev) => ({
              pronunciation,
              selectedVariantIdx: nextIdx,
              detailsOpen: prev.pronunciation === pronunciation ? prev.detailsOpen : false,
            }));
          }}
        />
      )}
    </span>
  );
};
