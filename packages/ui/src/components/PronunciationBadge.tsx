import type {
  Pronunciation,
  PronunciationCoverage,
  PronunciationVariant,
  ResolvedPersonPronunciation,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  playSingleAudioUrl,
  playSpeechSynthesisFallback,
  playTokenAudioUrls,
  stopActivePronunciation,
  stopPronunciationIfOwner,
} from '../browser/pronunciationPlayback.js';
import { cx } from '../lib/cx.js';
import {
  formatPronunciationScopePrefix,
  formatPronunciationScopeTitle,
  KINLOOM_VOCABULARY,
} from '../lib/vocabulary.js';
import { resolveAssetUrl } from './Atoms.js';
import pronunciationBadgeStyles from './PronunciationBadge.module.css';

export type PronunciationBadgeData = Pronunciation | ResolvedPersonPronunciation;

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

const SAFE_EXTERNAL_URL_RE = /^https?:\/\//i;

/**
 * Optical centering for a triangular play glyph inside a 24x24 circular button:
 * A 12-unit wide triangle geometrically centered on [6, 18] has its centroid at x = 10.
 * Shifting rightward by +16.67% of width (+2 units -> [8, 20]) places the centroid
 * at ((8 + 20 + 8) / 3, (5 + 12 + 19) / 3) = (12, 12), matching the circle's visual center.
 */
export const OPTICAL_PLAY_TRIANGLE_POINTS = '8 5 20 12 8 19';

export function isEnglishPronunciationLanguage(language?: string | null): boolean {
  const trimmed = language?.trim();
  if (!trimmed) {
    return true;
  }
  return /^en(?:[-_]|$)/i.test(trimmed);
}

function hasSingleEntryContent(
  entry?: Pick<Pronunciation, 'phonetic' | 'ipa' | 'audio_url' | 'note'> | null
): boolean {
  if (!entry) {
    return false;
  }
  return Boolean(
    entry.phonetic?.trim() || entry.ipa?.trim() || entry.audio_url?.trim() || entry.note?.trim()
  );
}

function extractTokenAudioUrls(pronunciation?: PronunciationBadgeData | null): readonly string[] {
  if (!pronunciation || !('token_audio_urls' in pronunciation)) {
    return [];
  }
  return pronunciation.token_audio_urls ?? [];
}

export function hasPronunciationContent(pronunciation?: PronunciationBadgeData | null): boolean {
  if (!pronunciation) {
    return false;
  }
  if (hasSingleEntryContent(pronunciation) || extractTokenAudioUrls(pronunciation).length > 0) {
    return true;
  }
  return Boolean(pronunciation.variants?.some((variant) => hasSingleEntryContent(variant)));
}

function sanitizeSourceUrl(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || !SAFE_EXTERNAL_URL_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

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
  const [playing, setPlaying] = useState(false);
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
  const stopSelfRef = useRef<(() => void) | null>(null);

  const variants: readonly PronunciationVariant[] =
    !compact && !iconOnly && pronunciation?.variants
      ? pronunciation.variants.filter((v) => hasSingleEntryContent(v))
      : [];

  const effectiveVariantIdx =
    selectedVariantIdx !== null && selectedVariantIdx < variants.length ? selectedVariantIdx : null;
  const activeEntry: Pronunciation | PronunciationVariant | null | undefined =
    effectiveVariantIdx !== null ? variants[effectiveVariantIdx] : pronunciation;

  useEffect(() => {
    return (): void => {
      stopPronunciationIfOwner(stopSelfRef.current);
    };
  }, []);

  const handleTogglePlay = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      event.preventDefault();

      if (playing) {
        stopActivePronunciation();
        return;
      }

      stopActivePronunciation();

      const onStopped = (): void => {
        setPlaying(false);
        if (stopSelfRef.current === onStopped) {
          stopSelfRef.current = null;
        }
      };

      const audioUrl = activeEntry?.audio_url?.trim();
      if (audioUrl) {
        const resolved = resolveAssetUrl(audioUrl, baseUrl);
        if (!resolved) {
          return;
        }
        stopSelfRef.current = onStopped;
        setPlaying(true);
        if (playSingleAudioUrl(resolved, onStopped)) {
          return;
        }
        onStopped();
      }

      if (effectiveVariantIdx === null) {
        const resolvedTokenUrls = extractTokenAudioUrls(pronunciation)
          .map((raw) => resolveAssetUrl(raw.trim(), baseUrl))
          .filter((url): url is string => Boolean(url));
        if (resolvedTokenUrls.length > 0) {
          stopSelfRef.current = onStopped;
          setPlaying(true);
          if (playTokenAudioUrls(resolvedTokenUrls, onStopped)) {
            return;
          }
          onStopped();
        }
      }

      // Pass natural orthography (`label`) rather than ALL-CAPS hyphenated respellings so
      // browser TTS speaks words instead of spelling stressed syllables letter by letter.
      stopSelfRef.current = onStopped;
      setPlaying(true);
      if (!playSpeechSynthesisFallback(label, activeEntry?.language, onStopped)) {
        onStopped();
      }
    },
    [playing, activeEntry, effectiveVariantIdx, pronunciation, baseUrl, label]
  );

  if (!pronunciation || !hasPronunciationContent(pronunciation) || !activeEntry) {
    return null;
  }

  const phonetic = activeEntry.phonetic?.trim() || '';
  const ipa = activeEntry.ipa?.trim() || '';
  const language = activeEntry.language?.trim() || '';
  const note = activeEntry.note?.trim() || '';
  const sourceLabel = activeEntry.source_label?.trim() || '';
  const safeSourceUrl = sanitizeSourceUrl(activeEntry.source_url);
  const primaryGuide = phonetic || ipa;
  const secondaryIpa = phonetic && ipa ? ipa : '';
  const primaryVariantLabel =
    pronunciation.region?.trim() ||
    (pronunciation.language?.trim() ? `Primary (${pronunciation.language.trim()})` : 'Primary');

  const hasDetails =
    !iconOnly &&
    !compact &&
    Boolean(secondaryIpa || note || sourceLabel || safeSourceUrl || variants.length > 0);

  const effectivePrefix =
    coverage === 'full' ? undefined : (prefix ?? formatPronunciationScopePrefix(coverage));
  const prefixTitle = formatPronunciationScopeTitle(coverage, matchedPart);

  const rootClassName = [
    'pronunciation-badge',
    compact ? 'is-compact' : '',
    playing ? 'is-playing' : '',
    detailsOpen ? 'is-details-open' : '',
    coverage && coverage !== 'full' ? `is-coverage-${coverage}` : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span className={cx(pronunciationBadgeStyles, rootClassName)} data-coverage={coverage ?? undefined}>
      <span className={cx(pronunciationBadgeStyles, 'pronunciation-primary-row')}>
        <button
          type="button"
          className={cx(
            pronunciationBadgeStyles,
            `pronunciation-play-btn print-hide${playing ? ' is-playing' : ''}`
          )}
          aria-label={`Listen to pronunciation of ${label}`}
          aria-pressed={playing}
          title={playing ? `Stop pronunciation of ${label}` : `Listen to pronunciation of ${label}`}
          onClick={handleTogglePlay}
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
        {!iconOnly && effectivePrefix && (
          <span className={cx(pronunciationBadgeStyles, 'pronunciation-prefix')} title={prefixTitle}>
            {effectivePrefix}:
          </span>
        )}
        {!iconOnly && primaryGuide && (
          <span
            className={cx(pronunciationBadgeStyles, 'pronunciation-guide')}
            translate="no"
            title={secondaryIpa ? `IPA: ${secondaryIpa}` : undefined}
          >
            {primaryGuide}
          </span>
        )}
        {!iconOnly && language && (
          <span
            className={cx(pronunciationBadgeStyles, 'pronunciation-lang')}
            translate="no"
            title={`Language: ${language}`}
          >
            {language}
          </span>
        )}
        {hasDetails && (
          <button
            type="button"
            className={cx(
              pronunciationBadgeStyles,
              `pronunciation-details-toggle print-hide${detailsOpen ? ' is-open' : ''}`
            )}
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
            <span>Pronunciation details</span>
            <span
              className={cx(pronunciationBadgeStyles, 'pronunciation-details-chevron')}
              aria-hidden="true"
            >
              {detailsOpen ? '▾' : '▸'}
            </span>
          </button>
        )}
      </span>

      {hasDetails && (
        <span
          id={detailsId}
          data-open={detailsOpen ? 'true' : 'false'}
          className={cx(
            pronunciationBadgeStyles,
            `pronunciation-details-panel${detailsOpen ? ' is-open' : ''}`
          )}
        >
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
          {variants.length > 0 && (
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
                  setInteractionState((prev) => ({
                    pronunciation,
                    selectedVariantIdx: null,
                    detailsOpen: prev.pronunciation === pronunciation ? prev.detailsOpen : false,
                  }));
                }}
              >
                {primaryVariantLabel}
              </button>
              {(() => {
                const seenKeys = new Map<string, number>();
                return variants.map((variant, idx) => {
                  const baseKey = [
                    variant.label,
                    variant.language ?? '',
                    variant.phonetic ?? '',
                    variant.ipa ?? '',
                    variant.audio_url ?? '',
                    variant.note ?? '',
                  ].join('|');
                  const occurrence = seenKeys.get(baseKey) ?? 0;
                  seenKeys.set(baseKey, occurrence + 1);
                  const variantKey = occurrence === 0 ? baseKey : `${baseKey}#${occurrence}`;
                  return (
                    <button
                      key={variantKey}
                      type="button"
                      className={cx(
                        pronunciationBadgeStyles,
                        `pronunciation-variant-btn${effectiveVariantIdx === idx ? ' is-active' : ''}`
                      )}
                      aria-pressed={effectiveVariantIdx === idx}
                      onClick={(e) => {
                        e.stopPropagation();
                        stopActivePronunciation();
                        setInteractionState((prev) => ({
                          pronunciation,
                          selectedVariantIdx: idx,
                          detailsOpen: prev.pronunciation === pronunciation ? prev.detailsOpen : false,
                        }));
                      }}
                    >
                      {variant.label}
                    </button>
                  );
                });
              })()}
            </span>
          )}
        </span>
      )}
    </span>
  );
};
