import type { EvidenceTier } from '@kinloom/core';
import { formatSourceTypeLabel } from '@kinloom/core';

export const GPS_SOURCE_TIER_LABELS: Readonly<Record<EvidenceTier, string>> = {
  primary: 'Original Source',
  published: 'Authored / Published Source',
  family: 'Authored / Family Account',
  derivative: 'Derivative Source',
  unverified: 'Citation Needed',
};

export const GPS_SOURCE_TIER_DESCRIPTIONS: Readonly<Record<EvidenceTier, string>> = {
  primary:
    'Original contemporary government, military, census, or vital source. Evaluate each claim individually for primary or secondary information.',
  published:
    'Authored or published county history, scholarly journal, probate abstract, newspaper, or institutional archive.',
  family:
    'Authored family memoir, lineage chart, or private family papers. Corroborate exact dates against original sources.',
  derivative:
    'Derivative database index, memorial transcription, or online extract compiled from an underlying source.',
  unverified: 'Imported family-tree claim without an attached original or archival source (Not Proved).',
};

const MANUSCRIPT_CODE_EXPANSIONS: Readonly<Record<string, string>> = {
  als: 'Autograph Letter Signed (ALS)',
  autograph_letter_signed: 'Autograph Letter Signed (ALS)',
  ls: 'Letter Signed (LS)',
  letter_signed: 'Letter Signed (LS)',
  al: 'Autograph Letter (AL)',
  autograph_letter: 'Autograph Letter (AL)',
  an: 'Autograph Note (AN)',
  autograph_note: 'Autograph Note (AN)',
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

export function formatDacsSourceTypeLabel(sourceType?: string): string {
  const normalized = (sourceType || '').trim().toLowerCase();
  if (!normalized) {
    return 'Archival record';
  }
  const expanded = MANUSCRIPT_CODE_EXPANSIONS[normalized];
  if (expanded) {
    return expanded;
  }
  return formatSourceTypeLabel(sourceType).replace(/\b(Papers|Records|Collection)\b/g, (word) =>
    word.toLowerCase()
  );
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
