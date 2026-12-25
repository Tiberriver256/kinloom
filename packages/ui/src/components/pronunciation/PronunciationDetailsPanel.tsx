import type { PronunciationVariant } from '@kinloom/core';
import type React from 'react';
import { stopActivePronunciation } from '../../browser/pronunciationPlayback.js';
import { cx } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import pronunciationBadgeStyles from '../PronunciationBadge.module.css';
import { buildKeyedVariants } from './pronunciationBadgeHelpers.js';

export interface PronunciationDetailsPanelProps {
  readonly detailsId: string;
  readonly detailsOpen: boolean;
  readonly primaryGuide?: string | undefined;
  readonly secondaryIpa: string;
  readonly note: string;
  readonly sourceLabel: string;
  readonly safeSourceUrl: string | null;
  readonly variants: readonly PronunciationVariant[];
  readonly effectiveVariantIdx: number | null;
  readonly primaryVariantLabel: string;
  readonly onSelectVariant: (variantIdx: number | null) => void;
}

export const PronunciationDetailsPanel: React.FC<PronunciationDetailsPanelProps> = ({
  detailsId,
  detailsOpen,
  primaryGuide,
  secondaryIpa,
  note,
  sourceLabel,
  safeSourceUrl,
  variants,
  effectiveVariantIdx,
  primaryVariantLabel,
  onSelectVariant,
}) => {
  const keyedVariants = buildKeyedVariants(variants);

  return (
    <span
      id={detailsId}
      data-open={detailsOpen ? 'true' : 'false'}
      className={cx(pronunciationBadgeStyles, `pronunciation-details-panel${detailsOpen ? ' is-open' : ''}`)}
    >
      {detailsOpen && primaryGuide && (
        <span className={cx(pronunciationBadgeStyles, 'pronunciation-details-guide')} translate="no">
          {primaryGuide}
        </span>
      )}
      {secondaryIpa && (
        <span
          className={cx(pronunciationBadgeStyles, 'pronunciation-ipa')}
          translate="no"
          title={`IPA: ${secondaryIpa}`}
        >
          {secondaryIpa}
        </span>
      )}
      {note && <span className={cx(pronunciationBadgeStyles, 'pronunciation-note')}>{note}</span>}
      {(sourceLabel || safeSourceUrl) && (
        <span className={cx(pronunciationBadgeStyles, 'pronunciation-source')}>
          {safeSourceUrl ? (
            <a
              href={safeSourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={cx(pronunciationBadgeStyles, 'pronunciation-source-link')}
            >
              {sourceLabel || KINLOOM_VOCABULARY.pronunciation.defaultSourceLabel}
            </a>
          ) : (
            sourceLabel
          )}
        </span>
      )}
      {keyedVariants.length > 0 && (
        <span
          className={cx(pronunciationBadgeStyles, 'pronunciation-variants print-hide')}
          role="group"
          aria-label={KINLOOM_VOCABULARY.pronunciation.variantsAria}
        >
          <button
            type="button"
            className={cx(
              pronunciationBadgeStyles,
              `pronunciation-variant-btn${effectiveVariantIdx === null ? ' is-active' : ''}`
            )}
            aria-pressed={effectiveVariantIdx === null}
            onClick={(e) => {
              e.stopPropagation();
              stopActivePronunciation();
              onSelectVariant(null);
            }}
          >
            {primaryVariantLabel}
          </button>
          {keyedVariants.map(({ key, variant, idx }) => (
            <button
              key={key}
              type="button"
              className={cx(
                pronunciationBadgeStyles,
                `pronunciation-variant-btn${effectiveVariantIdx === idx ? ' is-active' : ''}`
              )}
              aria-pressed={effectiveVariantIdx === idx}
              onClick={(e) => {
                e.stopPropagation();
                stopActivePronunciation();
                onSelectVariant(idx);
              }}
            >
              {variant.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
};
