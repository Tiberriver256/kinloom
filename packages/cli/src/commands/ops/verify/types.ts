import type {
  ArchiveBundle,
  DuplicateEntityCollection,
  DuplicateEntityIdEntry,
  KinloomSiteConfig,
  KinshipEdge,
  LivingNameHit,
  MediaItem,
  MediaLifespanFinding,
  Narrative,
  Place,
  parseNarrativeEnrichmentsYaml,
  RawEvent,
  RawPerson,
  SourceRecord,
} from '@kinloom/core';
import type { ExecutedPluginCheckResult, KinloomCliPlugin } from '../../../plugins.js';
import type { ArchiveLoadIssue } from '../../dataFiles.js';
import type { KnownRasterFormat } from '../shared/imageHeader.js';
import type { PortraitMediaAuditSummary } from '../shared/portraitMediaAudit.js';
import type { TreeHygieneSummary } from '../treeHygiene/types.js';

export type VerifyErrorCode =
  | 'SCHEMA_VALIDATION_ERROR'
  | 'YAML_SYNTAX_ERROR'
  | 'ARCHIVE_LOAD_ERROR'
  | 'INVALID_ARGUMENT'
  | 'VERIFY_ERROR';

export interface VerifyErrorReport {
  readonly ok: false;
  readonly repo: string;
  readonly duration_ms: number;
  readonly error_code: VerifyErrorCode;
  readonly message: string;
  readonly issues: readonly ArchiveLoadIssue[];
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

export interface VerifyCommandOptions {
  repoDir?: string;
  json?: boolean;
  strictHygiene?: boolean;
  strictPronunciation?: boolean;
  strictExternalMedia?: boolean;
  strictTrackedMedia?: boolean;
  strictBrandkit?: boolean;
  strictExtensionCss?: boolean;
  strictPortraitMedia?: boolean;
  plugins?: readonly KinloomCliPlugin[];
}

export interface VerifyDuplicateIdsResult {
  ok: boolean;
  duplicates: DuplicateEntityIdEntry[];
}

export interface VerifyUnknownKeyHit {
  collection: DuplicateEntityCollection;
  file: string;
  entityId: string;
  key: string;
  suggestion: string | null;
}

export interface VerifyUnknownKeysResult {
  ok: boolean;
  filesChecked: number;
  entriesChecked: number;
  hits: VerifyUnknownKeyHit[];
}

export interface VerifyCitationsResult {
  ok: boolean;
  narrativesChecked: number;
  errors: string[];
}

export interface VerifyInvalidPlace {
  id: string;
  reason: string;
}

export interface VerifyPlacesResult {
  ok: boolean;
  placesChecked: number;
  invalidPlaces: VerifyInvalidPlace[];
}

export interface VerifySsnHit {
  file: string;
  line: number;
  match: string;
}

export interface VerifySsnResult {
  ok: boolean;
  filesScanned: number;
  hits: VerifySsnHit[];
}

export interface VerifyCompileResult {
  ok: boolean;
  privateCounts: ArchiveBundle['meta']['counts'];
  publicCounts: ArchiveBundle['meta']['counts'];
  privateReviewFlags: string[];
  publicReviewFlags: string[];
  privateLivingLeaks: string[];
  publicLivingLeaks: string[];
  duplicateResidenceSpans: string[];
}

export interface VerifyMissingMediaFile {
  id: string;
  file: string;
  expectedPath: string;
  reason: string;
}

export interface VerifyDuplicateMediaFile {
  file: string;
  mediaIds: string[];
}

export interface VerifyDuplicateMediaHash {
  sha256: string;
  byteSize: number;
  files: string[];
  mediaIds: string[];
}

export interface VerifyMediaFormatMismatch {
  id: string;
  file: string;
  expectedPath: string;
  declaredFormat: KnownRasterFormat;
  detectedFormat: KnownRasterFormat;
  expectedExtension: string;
}

export type VerifyMediaLifespanFinding = MediaLifespanFinding;

export interface VerifyMediaResult {
  ok: boolean;
  mediaLayout: 'archive-media' | 'media';
  checkedCount: number;
  missingFiles: VerifyMissingMediaFile[];
  duplicateFiles: VerifyDuplicateMediaFile[];
  duplicateHashes?: VerifyDuplicateMediaHash[];
  formatMismatches?: VerifyMediaFormatMismatch[];
  lifespanFindings?: VerifyMediaLifespanFinding[];
}

export interface VerifyLivingNamesResult {
  ok: boolean;
  hits: LivingNameHit[];
}

export interface VerifyExternalMediaHit {
  file: string;
  entityId: string;
  field: string;
  url: string;
  host: string;
}

export interface VerifyExternalMediaResult {
  ok: boolean;
  checkedCount: number;
  hits: VerifyExternalMediaHit[];
}

export type VerifyTrackedBinaryExtension = '.mp3' | '.wav' | '.mp4';

export interface VerifyTrackedMediaFile {
  path: string;
  extension: VerifyTrackedBinaryExtension;
}

export interface VerifyTrackedMediaResult {
  ok: boolean;
  isGitRepo: boolean;
  trackedCount: number;
  files: VerifyTrackedMediaFile[];
}

export interface VerifyBrandkitManifestResult {
  ok: boolean;
  manifestPath: string;
  manifestExists: boolean;
  configuredTitle: string;
  expectedAccent: string;
  manifestName: string | null;
  manifestShortName: string | null;
  faviconLightAccent: string | null;
  swAccent: string | null;
  warnings: string[];
}

export interface VerifyExtensionColorHit {
  file: string;
  line: number;
  literal: string;
}

export interface VerifyExtensionThemeTokensResult {
  ok: boolean;
  filesScanned: number;
  hits: VerifyExtensionColorHit[];
}

export type VerifyPortraitMediaResult = PortraitMediaAuditSummary;

export interface VerifyCommandResult {
  ok: boolean;
  repo: string;
  duration_ms: number;
  strictHygiene: boolean;
  strictPronunciation: boolean;
  strictExternalMedia: boolean;
  strictTrackedMedia: boolean;
  strictBrandkit: boolean;
  strictExtensionCss: boolean;
  strictPortraitMedia: boolean;
  checks: {
    duplicateIds: VerifyDuplicateIdsResult;
    unknownKeys: VerifyUnknownKeysResult;
    citations: VerifyCitationsResult;
    places: VerifyPlacesResult;
    ssn: VerifySsnResult;
    compile: VerifyCompileResult;
    media: VerifyMediaResult;
    livingNames: VerifyLivingNamesResult;
    pronunciation: ExecutedPluginCheckResult;
    externalMedia: VerifyExternalMediaResult;
    trackedMedia: VerifyTrackedMediaResult;
    brandkitManifest: VerifyBrandkitManifestResult;
    extensionThemeTokens: VerifyExtensionThemeTokensResult;
    portraitMedia: VerifyPortraitMediaResult;
  };
  pluginChecks: ExecutedPluginCheckResult[];
  hygiene: TreeHygieneSummary;
  warnings: string[];
  errors: string[];
  rendered: string;
}

export interface LoadedVerifyArchive {
  repoDir: string;
  dataDir: string;
  siteConfig: KinloomSiteConfig;
  people: RawPerson[];
  events: RawEvent[];
  places: Place[];
  sources: SourceRecord[];
  kinship: KinshipEdge[];
  media: MediaItem[];
  narratives: Narrative[];
  enrichments: ReturnType<typeof parseNarrativeEnrichmentsYaml>;
  yamlTexts: Array<{ name: string; content: string }>;
  parsedYamlCollections?: ReadonlyMap<string, unknown> | undefined;
}
