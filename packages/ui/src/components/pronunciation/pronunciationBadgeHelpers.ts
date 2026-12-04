import type {
  Pronunciation,
  PronunciationCoverage,
  PronunciationVariant,
  ResolvedPersonPronunciation,
} from '@kinloom/core';
import { formatPronunciationScopePrefix, formatPronunciationScopeTitle } from '../../lib/vocabulary.js';

export type PronunciationBadgeData = Pronunciation | ResolvedPersonPronunciation;

const SAFE_EXTERNAL_URL_RE = /^https?:\/\//i;

export function isEnglishPronunciationLanguage(language?: string | null): boolean {
  const trimmed = language?.trim();
  if (!trimmed) {
    return true;
  }
  return /^en(?:[-_]|$)/i.test(trimmed);
}

export function hasSingleEntryContent(
  entry?: Pick<Pronunciation, 'phonetic' | 'ipa' | 'audio_url' | 'note'> | null
): boolean {
  if (!entry) {
    return false;
  }
  return Boolean(
    entry.phonetic?.trim() || entry.ipa?.trim() || entry.audio_url?.trim() || entry.note?.trim()
  );
}

export function extractTokenAudioUrls(pronunciation?: PronunciationBadgeData | null): readonly string[] {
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

export function sanitizeSourceUrl(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || !SAFE_EXTERNAL_URL_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export interface PronunciationBadgeViewModel {
  readonly variants: readonly PronunciationVariant[];
  readonly effectiveVariantIdx: number | null;
  readonly activeEntry: Pronunciation | PronunciationVariant | null | undefined;
  readonly primaryGuide: string;
  readonly secondaryIpa: string;
  readonly language: string;
  readonly note: string;
  readonly sourceLabel: string;
  readonly safeSourceUrl: string | null;
  readonly primaryVariantLabel: string;
  readonly hasDetails: boolean;
  readonly effectivePrefix: string | undefined;
  readonly prefixTitle: string | undefined;
  readonly rootClassName: string;
}

export function derivePronunciationViewModel(params: {
  readonly pronunciation: PronunciationBadgeData | null | undefined;
  readonly selectedVariantIdx: number | null;
  readonly detailsOpen: boolean;
  readonly playing: boolean;
  readonly compact: boolean;
  readonly iconOnly: boolean;
  readonly prefix?: string | undefined;
  readonly coverage?: PronunciationCoverage | undefined;
  readonly matchedPart?: string | undefined;
  readonly className?: string | undefined;
}): PronunciationBadgeViewModel {
  const {
    pronunciation,
    selectedVariantIdx,
    detailsOpen,
    playing,
    compact,
    iconOnly,
    prefix,
    coverage,
    matchedPart,
    className,
  } = params;

  const variants: readonly PronunciationVariant[] =
    !compact && !iconOnly && pronunciation?.variants
      ? pronunciation.variants.filter((v) => hasSingleEntryContent(v))
      : [];
  const effectiveVariantIdx =
    selectedVariantIdx !== null && selectedVariantIdx < variants.length ? selectedVariantIdx : null;
  const activeEntry: Pronunciation | PronunciationVariant | null | undefined =
    effectiveVariantIdx !== null ? variants[effectiveVariantIdx] : pronunciation;

  const phonetic = activeEntry?.phonetic?.trim() || '';
  const ipa = activeEntry?.ipa?.trim() || '';
  const language = activeEntry?.language?.trim() || '';
  const note = activeEntry?.note?.trim() || '';
  const sourceLabel = activeEntry?.source_label?.trim() || '';
  const safeSourceUrl = sanitizeSourceUrl(activeEntry?.source_url);
  const primaryGuide = phonetic || ipa;
  const secondaryIpa = phonetic && ipa ? ipa : '';
  const primaryVariantLabel =
    pronunciation?.region?.trim() ||
    (pronunciation?.language?.trim() ? `Primary (${pronunciation.language.trim()})` : 'Primary');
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

  return {
    variants,
    effectiveVariantIdx,
    activeEntry,
    primaryGuide,
    secondaryIpa,
    language,
    note,
    sourceLabel,
    safeSourceUrl,
    primaryVariantLabel,
    hasDetails,
    effectivePrefix,
    prefixTitle,
    rootClassName,
  };
}

export function buildKeyedVariants(
  variants: readonly PronunciationVariant[]
): ReadonlyArray<{ readonly key: string; readonly variant: PronunciationVariant; readonly idx: number }> {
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
    const key = occurrence === 0 ? baseKey : `${baseKey}#${occurrence}`;
    return { key, variant, idx };
  });
}
