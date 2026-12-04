import type { EvidenceTier } from '@kinloom/core';

export interface ActiveScanPreview {
  readonly url: string;
  readonly title: string;
  readonly citation?: string | undefined;
}

export const GPS_SOURCE_TIER_LABELS: Readonly<Record<EvidenceTier, string>> = {
  primary: 'Original Source',
  published: 'Authored / Published Source',
  family: 'Authored / Family Account',
  derivative: 'Derivative Source',
  unverified: 'Citation Needed',
};

const PRESERVED_CAPTION_ABBREV =
  /\b(?:ca|n\.d|in|cm|mm|ft|U\.S|D\.C|Jr|Sr|Dr|St|p|pp|fol|no|vol|ed|rev|obv)\.$/;

export function formatGpsEvidenceBasis(confidence?: 'high' | 'medium' | 'low', tier?: EvidenceTier): string {
  if (tier === 'unverified') {
    return 'Not Proved';
  }
  if (confidence === 'high') {
    return 'Direct evidence';
  }
  if (confidence === 'medium') {
    return 'Indirect evidence · Probable';
  }
  if (confidence === 'low') {
    return 'Indirect evidence · Possible';
  }
  return 'Recorded evidence';
}

export function formatGpsSummaryLabel(rawLabel: string): string {
  return rawLabel
    .replace(/\bPrimary\b/g, 'Original')
    .replace(/\bPublished\b/g, 'Authored')
    .replace(/\bIndexes\b/g, 'Derivatives')
    .replace(/\bIndex\b/g, 'Derivative');
}

export function formatTombstoneCaption(raw: string): string {
  let text = raw
    .trim()
    .replace(/(\d)\s*[xX]\s*(\d)/g, '$1 × $2')
    .replace(/(\d)[“”]/g, '$1″')
    .replace(/(\d)[‘’]/g, '$1′');
  if (text.endsWith('.') && !PRESERVED_CAPTION_ABBREV.test(text) && !/\.\s+[A-Z]/.test(text.slice(0, -1))) {
    text = text.slice(0, -1);
  }
  return text;
}
