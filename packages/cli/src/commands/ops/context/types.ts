import type { PrivacyConfig, ResolvedPersonPronunciation } from '@kinloom/core';
import type { StyleAuditCounts, StyleAuditFinding } from '../shared/styleAuditCore.js';

export const REDACTED_RELATIVE_LABEL = '[Living relative redacted]';

export interface ContextCommandOptions {
  repoDir?: string;
  personId: string;
  ancestryDir?: string | undefined;
  includeFamily?: boolean;
  full?: boolean;
  audit?: boolean;
  json?: boolean;
}

export interface ContextKinshipEdge {
  from: string;
  to: string;
  relation: string;
  family_xref?: string | null;
}

export interface ContextRelativeEntry {
  id: string;
  full_name: string;
  lifespan: string;
  gedcom_xref: string | null;
}

export type ContextRelativeListItem = ContextRelativeEntry | typeof REDACTED_RELATIVE_LABEL;

export interface ContextRecordImage {
  path: string;
  recordImageId: string | null;
  bytes: number;
  sourceTitle: string | null;
}

export type ContextRelativeRelation = 'parent' | 'spouse' | 'child' | 'sibling';

export interface ContextRelativeRecordImage extends ContextRecordImage {
  relativeId: string;
  relativeName: string;
  relation: ContextRelativeRelation;
  personDbId: string;
}

export interface ContextRelativeArchiveMedia {
  id: string;
  file: string;
  caption: string;
  relation: ContextRelativeRelation;
  relativeId: string;
}

export interface ContextAncestryFact {
  type: string;
  date?: string;
  place?: string;
  value?: string;
  description?: string;
  targetPerson?: {
    name: string;
    lifeRange: string | null;
    pid: string | null;
  };
  sourceCount?: number;
}

export interface ContextAncestrySource {
  title: string;
  detail?: string;
  citationId?: string;
  databaseId?: string;
  recordId?: string;
  recordImageId?: string;
}

export type ContextAncestrySummary =
  | {
      matchMode: 'gedcom_xref' | 'fullName';
      jsonPath: string;
      redacted: true;
      note: typeof REDACTED_RELATIVE_LABEL;
    }
  | {
      matchMode: 'gedcom_xref' | 'fullName';
      jsonPath: string;
      redacted?: false;
      personDbId: string;
      fullName: string | null;
      lifeRange: string | null;
      birthDate: string | null;
      birthPlace: string | null;
      deathDate: string | null;
      deathPlace: string | null;
      factsUrl: string | null;
      redactedLivingFactsCount: number;
      facts: ContextAncestryFact[];
      sources: ContextAncestrySource[];
      recordImages: ContextRecordImage[];
    };

export interface ContextYamlLocation {
  file: string;
  line: number;
  endLine: number;
}

export interface ContextAuditLocations {
  person: ContextYamlLocation | null;
  events: Record<string, ContextYamlLocation>;
  places: Record<string, ContextYamlLocation>;
  sources: Record<string, ContextYamlLocation>;
  media: Record<string, ContextYamlLocation>;
  narratives: Record<string, ContextYamlLocation>;
}

export interface ContextNameHygieneIssue {
  code: 'suffix-as-surname' | 'trailing-suffix-in-surname';
  field: 'surname';
  value: string;
  detectedSuffix: string;
  message: string;
}

export interface ContextNameHygieneResult {
  ok: boolean;
  issues: ContextNameHygieneIssue[];
}

export interface ContextResolvedMediaItem {
  kind: 'portrait' | 'media';
  id: string;
  url: string;
  exists: boolean;
  resolvedPath: string | null;
  byteSize?: number;
  reason?: string;
}

export interface ContextDuplicateMediaWarning {
  kind: 'duplicate_sha256';
  code: 'duplicate_media';
  mediaId: string;
  url: string;
  resolvedPath: string;
  sha256: string;
  byteSize: number;
  matchingMediaIds: string[];
  matchingFiles: string[];
  message: string;
}

export interface ContextMediaResolutionResult {
  ok: boolean;
  total: number;
  existingCount: number;
  missingCount: number;
  items: ContextResolvedMediaItem[];
  duplicateMediaWarnings?: ContextDuplicateMediaWarning[];
}

export interface ContextAuditLifespan {
  birthEdtf: string | null;
  deathEdtf: string | null;
  exact: boolean;
  years: number | null;
  months: number | null;
  days: number | null;
  totalDays: number | null;
  label: string;
}

export interface ContextAuditEventAge {
  eventId: string;
  title: string;
  eventKind: string;
  edtfDate: string;
  line: number | null;
  exact: boolean;
  beforeBirth: boolean;
  afterDeath: boolean;
  years: number | null;
  months: number | null;
  days: number | null;
  label: string;
}

export type ContextChronologyAnomalyKind =
  | 'birth-after-death'
  | 'parent-age-at-birth'
  | 'birth-after-parent-death'
  | 'event-after-death'
  | 'event-before-birth'
  | 'stated-age-drift'
  | 'duplicate-vital-event'
  | 'conflicting-vital-date';

export interface ContextChronologyAnomaly {
  kind: ContextChronologyAnomalyKind;
  severity: 'error' | 'warning';
  message: string;
  recordId?: string;
  file?: string;
  line?: number;
}

export interface ContextChronologyAuditResult {
  ok: boolean;
  lifespan: ContextAuditLifespan;
  eventAges: ContextAuditEventAge[];
  anomalies: ContextChronologyAnomaly[];
}

export interface ContextPrivacyScanHit {
  location: string;
  matchedName: string;
  livingPersonId: string;
  excerpt: string;
}

/**
 * Living-person privacy scan over RAW pre-scrubbed public text attached to the target
 * person before `scrubDeep` runs. Returned `context` records remain scrubbed.
 */
export interface ContextPrivacyScanResult {
  ok: boolean;
  privacyFilterState: 'raw-pre-scrub';
  livingPeopleChecked: number;
  hitCount: number;
  hits: ContextPrivacyScanHit[];
}

export interface ContextStyleAuditResult {
  ok: boolean;
  counts: StyleAuditCounts;
  findings: StyleAuditFinding[];
}

/**
 * Single-shot profile audit bundle returned on `PersonContextPayload.audit` only when
 * `options.audit === true`.
 *
 * Privacy-filter state:
 * - `audit.privacyScan` inspects RAW pre-scrubbed public text so real leaks in local
 *   `data/*.yaml` files are reported accurately.
 * - All records on the surrounding `PersonContextPayload` (`person`, `relatives`,
 *   `events`, `places`, `sources`, `media`, `narratives`) remain privacy-scrubbed.
 */
export interface ContextAuditBundle {
  ok: boolean;
  locations: ContextAuditLocations;
  nameHygiene: ContextNameHygieneResult;
  mediaResolution: ContextMediaResolutionResult;
  chronology: ContextChronologyAuditResult;
  privacyScan: ContextPrivacyScanResult;
  styleAudit: ContextStyleAuditResult;
}

export interface PersonContextPayload {
  repoDir: string;
  person: Record<string, unknown>;
  relatives: {
    parents: ContextRelativeListItem[];
    spouses: ContextRelativeListItem[];
    children: ContextRelativeListItem[];
    siblings?: ContextRelativeListItem[];
  };
  kinship: ContextKinshipEdge[];
  pronunciation: ResolvedPersonPronunciation | null;
  events: Record<string, unknown>[];
  places: Record<string, unknown>[];
  sources: Record<string, unknown>[];
  media: Record<string, unknown>[];
  narratives: Record<string, unknown>[];
  ancestry: ContextAncestrySummary | null;
  relativeRecordImages: ContextRelativeRecordImage[];
  relativeArchiveMedia: ContextRelativeArchiveMedia[];
  audit?: ContextAuditBundle;
}

export interface ContextCommandResult {
  context: PersonContextPayload;
  rendered: string;
  bytesOut: number;
}

export interface LooseYamlRecord {
  [key: string]: unknown;
}

export interface RelativeIdGroups {
  parentIds: Set<string>;
  spouseIds: Set<string>;
  childIds: Set<string>;
  siblingIds: Set<string>;
}

export interface LivingPrivacyState {
  livingIds: Set<string>;
  livingAncestryPids: Set<string>;
  livingNamePattern: RegExp | null;
  privacy: Partial<PrivacyConfig>;
}

export interface ArchiveYamlRawTexts {
  peopleText: string | null;
  kinshipText: string | null;
  eventsText: string | null;
  placesText: string | null;
  sourcesText: string | null;
  mediaText: string | null;
  narrativesText: string | null;
}

export interface ArchiveYamlBlocks {
  configText: string | null;
  rawTexts?: ArchiveYamlRawTexts;
  peopleBlocks: string[];
  kinshipBlocks: string[];
  eventBlocks: string[];
  placeBlocks: string[];
  sourceBlocks: string[];
  mediaBlocks: string[];
  narrativeBlocks: string[];
}
