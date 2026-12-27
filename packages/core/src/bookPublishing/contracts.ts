import { z } from 'zod';
import type { BookLedgerV2 } from './bookLedger.js';

export const BOOK_IR_SCHEMA_VERSION = '2.1.0' as const;
export const BOOK_TYPST_ENGINE_VERSION = '2.3.4' as const;

/** Amazon Send to Kindle app and service hard file-size cap (50 MB decimal). */
export const EPUB_KINDLE_HARD_CAP_BYTES = 50_000_000 as const;
/** Default Poka-yoke maximum size per emitted EPUB volume (45 MiB). */
export const EPUB_DEFAULT_MAX_BYTES = 45 * 1024 * 1024;
/** Planning target size per emitted EPUB volume (42 MiB). */
export const EPUB_TARGET_BYTES = 42 * 1024 * 1024;
/** KDP-recommended 1.6:1 shelf cover pixel dimensions. */
export const EPUB_COVER_WIDTH_PX = 1000 as const;
export const EPUB_COVER_HEIGHT_PX = 1600 as const;
/** E-reader interior raster image ceiling (fits Kindle 5 MB and Apple Books 4M-pixel caps). */
export const EPUB_IMAGE_MAX_EDGE_PX = 1200 as const;
export const EPUB_IMAGE_MAX_BYTES = 1_572_864 as const;

export const BOOK_BACKEND_KINDS = ['static', 'github-actions', 'cloudflare-container'] as const;
export const BookBackendKindSchema = z.enum(BOOK_BACKEND_KINDS);
export type BookBackendKind = z.infer<typeof BookBackendKindSchema>;

export const BOOK_BACKEND_HEALTH_STATUSES = [
  'healthy',
  'degraded',
  'unhealthy',
  'static_pipeline',
  'unconfigured',
] as const;
export const BookBackendHealthStatusSchema = z.enum(BOOK_BACKEND_HEALTH_STATUSES);
export type BookBackendHealthStatus = z.infer<typeof BookBackendHealthStatusSchema>;

export const BOOK_BACKEND_CHECK_STATUSES = ['pass', 'warn', 'fail'] as const;
export const BookBackendCheckStatusSchema = z.enum(BOOK_BACKEND_CHECK_STATUSES);
export type BookBackendCheckStatus = z.infer<typeof BookBackendCheckStatusSchema>;

export const BOOK_BACKEND_BUILD_STATUSES = [
  'idle',
  'queued',
  'running',
  'succeeded',
  'failed',
  'skipped_unchanged',
] as const;
export const BookBackendBuildStatusSchema = z.enum(BOOK_BACKEND_BUILD_STATUSES);
export type BookBackendBuildStatus = z.infer<typeof BookBackendBuildStatusSchema>;

/**
 * Validates a standard 5-field POSIX cron expression (minute hour dom month dow)
 * and normalizes runs of ASCII spaces to a single space.
 */
export const CronExpressionSchema = z
  .string()
  .refine((value) => !/[\r\n\t\v\f]/.test(value), {
    message: 'Cron expression must not contain newline or tab characters.',
  })
  .transform((value) =>
    value
      .trim()
      .split(' ')
      .filter((part) => part.length > 0)
      .join(' ')
  )
  .refine(
    (value) => {
      const fields = value.split(' ');
      if (fields.length !== 5) {
        return false;
      }
      return fields.every((field) => /^[0-9*/,-]+$/.test(field));
    },
    {
      message:
        'Cron expression must have 5 space-separated fields (minute hour day-of-month month day-of-week).',
    }
  );

export const PLUGIN_VERSION_MAX_LENGTH = 64;
const PLUGIN_VERSION_SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/**
 * Validates a strict semver plugin version string (for example "0.156.0" or "0.156.0-rc.1").
 */
export const PluginVersionSchema = z
  .string()
  .min(1)
  .max(PLUGIN_VERSION_MAX_LENGTH)
  .regex(
    PLUGIN_VERSION_SEMVER_PATTERN,
    'Plugin version must be a valid semver string (for example, "0.156.0" or "0.156.0-rc.1").'
  );

export const BookBackendCapabilitiesSchema = z.object({
  supportsLiveHealth: z.boolean(),
  supportsSchedule: z.boolean(),
  supportsManualTrigger: z.boolean(),
  supportsDeploymentSync: z.boolean(),
});
export type BookBackendCapabilities = z.infer<typeof BookBackendCapabilitiesSchema>;

export const BookBackendScheduleStateSchema = z.object({
  supported: z.boolean(),
  enabled: z.boolean(),
  cron: z.string().nullable(),
  timezone: z.string(),
  description: z.string(),
  lastRunAt: z.string().nullable(),
  nextRunAt: z.string().nullable(),
  source: z.string(),
});
export type BookBackendScheduleState = z.infer<typeof BookBackendScheduleStateSchema>;

export const BookBackendScheduleUpdateSchema = z.object({
  enabled: z.boolean(),
  cron: CronExpressionSchema,
  timezone: z.string().trim().min(1).max(64).default('UTC'),
});
export type BookBackendScheduleUpdate = z.infer<typeof BookBackendScheduleUpdateSchema>;

export const BookBackendChangeCheckResultSchema = z.object({
  needsRebuild: z.boolean(),
  reason: z.enum(['never_published', 'content_changed', 'engine_updated', 'forced', 'up_to_date']),
  currentContentHash: z.string().min(1),
  publishedContentHash: z.string().nullable(),
  engineVersion: z.string().min(1),
  publishedEngineVersion: z.string().nullable(),
  checkedAt: z.string().min(1),
});
export type BookBackendChangeCheckResult = z.infer<typeof BookBackendChangeCheckResultSchema>;

export const BookBackendSetupCheckSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  status: BookBackendCheckStatusSchema,
  detail: z.string().min(1),
  remediation: z.string().optional(),
});
export type BookBackendSetupCheck = z.infer<typeof BookBackendSetupCheckSchema>;

export const BookBackendSetupReportSchema = z.object({
  backendId: z.string().min(1),
  backendKind: BookBackendKindSchema,
  ready: z.boolean(),
  summary: z.string().min(1),
  checkedAt: z.string().min(1),
  checks: z.array(BookBackendSetupCheckSchema),
});
export type BookBackendSetupReport = z.infer<typeof BookBackendSetupReportSchema>;

export const BookBackendHealthReportSchema = z.object({
  backendId: z.string().min(1),
  backendKind: BookBackendKindSchema,
  status: BookBackendHealthStatusSchema,
  monitored: z.boolean(),
  summary: z.string().min(1),
  checkedAt: z.string().min(1),
  lastBuildAt: z.string().nullable(),
  lastBuildStatus: BookBackendBuildStatusSchema,
  lastBuildUrl: z.string().nullable().optional(),
  contentHashDrift: z.boolean(),
  pluginVersionDrift: z.boolean(),
  deployedPluginVersion: z.string().nullable(),
  expectedPluginVersion: z.string().min(1),
  checks: z.array(BookBackendSetupCheckSchema),
});
export type BookBackendHealthReport = z.infer<typeof BookBackendHealthReportSchema>;

export const BookBackendTriggerRequestSchema = z.object({
  force: z.boolean().default(false),
  reason: z.string().trim().max(240).optional(),
  triggeredBy: z.string().trim().min(1).max(160).optional(),
  formats: z.array(z.enum(['portrait-pdf', 'landscape-pdf', 'epub'])).optional(),
});
export type BookBackendTriggerRequest = z.infer<typeof BookBackendTriggerRequestSchema>;

export const BookBackendTriggerResultSchema = z.object({
  accepted: z.boolean(),
  status: BookBackendBuildStatusSchema,
  runId: z.string().nullable(),
  runUrl: z.string().nullable(),
  message: z.string().min(1),
  triggeredAt: z.string().min(1),
});
export type BookBackendTriggerResult = z.infer<typeof BookBackendTriggerResultSchema>;

export const BookBackendSyncDeploymentRequestSchema = z.object({
  targetVersion: PluginVersionSchema,
  previousVersion: PluginVersionSchema.nullable().optional(),
  preserveSchedule: z.boolean().default(true),
  dryRun: z.boolean().default(false),
});
export type BookBackendSyncDeploymentRequest = z.infer<typeof BookBackendSyncDeploymentRequestSchema>;

export const BookBackendSyncDeploymentResultSchema = z.object({
  updated: z.boolean(),
  targetVersion: z.string().min(1),
  previousVersion: z.string().nullable(),
  targetResource: z.string().min(1),
  summary: z.string().min(1),
  syncedAt: z.string().min(1),
  changeUrl: z.string().nullable().optional(),
});
export type BookBackendSyncDeploymentResult = z.infer<typeof BookBackendSyncDeploymentResultSchema>;

// biome-ignore lint/suspicious/noControlCharactersInRegex: reject ASCII control characters in relative preview paths
const RELATIVE_PATH_CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/**
 * Validates that a cover preview URL is a safe same-origin relative path
 * (starting with `/` or `./`, never protocol-relative `//`, absolute `http(s)://`,
 * `javascript:`, `data:`, backslash, or `..` traversal).
 */
export function isSafeSameOriginRelativePath(raw: string | null | undefined): raw is string {
  if (!raw) {
    return false;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || RELATIVE_PATH_CONTROL_CHARS_RE.test(trimmed)) {
    return false;
  }
  if (trimmed.startsWith('//') || trimmed.includes('://') || trimmed.includes('\\')) {
    return false;
  }
  if (!trimmed.startsWith('/') && !trimmed.startsWith('./')) {
    return false;
  }
  const pathWithoutQuery = trimmed.split(/[?#]/, 1)[0] ?? '';
  if (pathWithoutQuery.split('/').some((seg) => seg === '..')) {
    return false;
  }
  return true;
}

/**
 * Pre-filtered chapter outline entry for a published book artifact manifest.
 * Living-person redaction must be applied before generating chapter outline entries.
 */
export const BookPublishedChapterOutlineEntrySchema = z.object({
  title: z.string().min(1),
  startPage: z.number().int().min(1).optional(),
});
export type BookPublishedChapterOutlineEntry = z.infer<typeof BookPublishedChapterOutlineEntrySchema>;

export const BOOK_PUBLISHED_ARTIFACT_FORMATS = [
  'portrait-pdf',
  'landscape-pdf',
  'epub',
  'epub-bundle',
] as const;
export const BookPublishedArtifactFormatSchema = z.enum(BOOK_PUBLISHED_ARTIFACT_FORMATS);
export type BookPublishedArtifactFormat = z.infer<typeof BookPublishedArtifactFormatSchema>;

export const BOOK_PUBLISHED_ARTIFACT_KINDS = ['interior', 'cover', 'epub', 'epub-bundle'] as const;
export const BookPublishedArtifactKindSchema = z.enum(BOOK_PUBLISHED_ARTIFACT_KINDS);
export type BookPublishedArtifactKind = z.infer<typeof BookPublishedArtifactKindSchema>;

export const BookPublishedArtifactEntrySchema = z.object({
  artifactId: z.string().min(1),
  format: BookPublishedArtifactFormatSchema,
  kind: BookPublishedArtifactKindSchema,
  volumeNumber: z.number().int().min(1),
  totalVolumes: z.number().int().min(1),
  volumeTitle: z.string().min(1),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  byteLength: z.number().int().min(0),
  pageCount: z.number().int().min(0).optional(),
  /** Optional privacy-safe same-origin relative cover thumbnail path (living-person portraits excluded). */
  coverPreviewUrl: z
    .string()
    .min(1)
    .refine((value) => isSafeSameOriginRelativePath(value), {
      message: 'coverPreviewUrl must be a safe same-origin relative path.',
    })
    .optional(),
  /** Optional privacy-safe chapter outline entries for this edition. */
  chapterSummaries: z.array(BookPublishedChapterOutlineEntrySchema).optional(),
  /** Total EPUB volumes packaged inside a multi-volume `.zip` box-set bundle. */
  epubVolumeCount: z.number().int().min(1).optional(),
  /** True when the artifact passed Kindle-safe size, media-type, and link validation gates. */
  kindleCompatible: z.boolean().optional(),
  sha256: z.string().min(1),
  r2Key: z.string().min(1),
});
export type BookPublishedArtifactEntry = z.infer<typeof BookPublishedArtifactEntrySchema>;

export const BookPublishedManifestSchema = z.object({
  contentHash: z.string().min(1),
  engineVersion: z.string().min(1),
  irSchemaVersion: z.string().min(1),
  edition: z.enum(['public', 'private']).optional(),
  publishedAt: z.string().min(1),
  publishedBy: z.string().min(1),
  backendKind: BookBackendKindSchema,
  totalPeople: z.number().int().min(0),
  totalVolumes: z.number().int().min(1),
  /** Optional EPUB volume count when byte-budget splitting differs from print volume count. */
  epubTotalVolumes: z.number().int().min(1).optional(),
  artifacts: z.array(BookPublishedArtifactEntrySchema),
});
export type BookPublishedManifest = z.infer<typeof BookPublishedManifestSchema>;

/**
 * Target locator used by multi-volume EPUB rendering to rewrite links pointing to
 * relatives whose full biographical dossier lives in a different EPUB volume.
 */
export interface EpubVolumeCrossRefTarget {
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly registerNumber?: string | undefined;
  readonly dossierNumber?: number | undefined;
}

/**
 * Planned EPUB volume slice produced by `@kinloom/server`'s byte-budgeted EPUB planner.
 * Lives outside `BookLedgerV2` so ephemeral byte splits never mutate permanent NGSQ numbering.
 */
export interface EpubVolumePlanEntry {
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly volumeTitle: string;
  readonly yearSpan: string;
  readonly personRangeLabel: string;
  readonly registerRangeLabel?: string | undefined;
  readonly personIds: readonly string[];
  readonly chapterIds: readonly string[];
  readonly personCount: number;
  readonly estimatedBytes: number;
  readonly estimatedMediaBytes: number;
  readonly estimatedTextBytes: number;
  readonly uniqueMediaCount: number;
  readonly sourcePdfVolumeNumber?: number | undefined;
}

/**
 * Deterministic multi-volume EPUB split plan shared across CLI publishing, on-demand routes, and UI.
 */
export interface EpubMultiVolumePlan {
  readonly volumes: readonly EpubVolumePlanEntry[];
  readonly totalVolumes: number;
  readonly maxBytes: number;
  readonly targetBytes: number;
  readonly totalEstimatedBytes: number;
  readonly alignedWithPdfVolumes: boolean;
  readonly personVolumeMap: Readonly<Record<string, number>>;
  readonly warnings: readonly string[];
}

/**
 * Runtime context passed by Kinloom Server into any BookPublishingBackend plugin.
 */
export interface BookBackendContext {
  readonly siteOrigin: string;
  readonly currentContentHash: string;
  readonly publishedContentHash: string | null;
  readonly engineVersion: string;
  readonly publishedEngineVersion: string | null;
  readonly pluginVersion: string;
  readonly syncedPluginVersion: string | null;
  readonly lastBuildAt: string | null;
  readonly lastBuildStatus: BookBackendBuildStatus;
  readonly nowIso: string;
  readonly fetchImpl?: typeof fetch | undefined;
}

/**
 * Unified contract implemented by all three Kinloom book publishing backends:
 * - `@kinloom/book-backend-static` (build-time static pipeline, no live health monitoring)
 * - `@kinloom/book-backend-github-actions` (scheduled GitHub Actions polling + R2 artifact upload)
 * - `@kinloom/book-backend-cloudflare-container` (Cloudflare Containers Typst worker)
 */
export interface BookPublishingBackend {
  readonly id: string;
  readonly kind: BookBackendKind;
  readonly displayName: string;
  readonly version: string;
  readonly capabilities: BookBackendCapabilities;
  checkForChanges(ctx: BookBackendContext): Promise<BookBackendChangeCheckResult>;
  triggerBuild(
    ctx: BookBackendContext,
    request?: BookBackendTriggerRequest
  ): Promise<BookBackendTriggerResult>;
  getSchedule(ctx: BookBackendContext): Promise<BookBackendScheduleState>;
  updateSchedule(
    ctx: BookBackendContext,
    update: BookBackendScheduleUpdate
  ): Promise<BookBackendScheduleState>;
  getHealth(ctx: BookBackendContext): Promise<BookBackendHealthReport>;
  inspectSetup(ctx: BookBackendContext): Promise<BookBackendSetupReport>;
  syncDeployment(
    ctx: BookBackendContext,
    request: BookBackendSyncDeploymentRequest
  ): Promise<BookBackendSyncDeploymentResult>;
}

/**
 * Shared pure change-detection evaluator used by all backend implementations so
 * hash & engine-version drift semantics are 100% consistent across backends.
 */
export function evaluateBookBackendChangeCheck(
  ctx: Pick<
    BookBackendContext,
    'currentContentHash' | 'publishedContentHash' | 'engineVersion' | 'publishedEngineVersion' | 'nowIso'
  >,
  force = false
): BookBackendChangeCheckResult {
  if (force) {
    return {
      needsRebuild: true,
      reason: 'forced',
      currentContentHash: ctx.currentContentHash,
      publishedContentHash: ctx.publishedContentHash,
      engineVersion: ctx.engineVersion,
      publishedEngineVersion: ctx.publishedEngineVersion,
      checkedAt: ctx.nowIso,
    };
  }
  if (!ctx.publishedContentHash) {
    return {
      needsRebuild: true,
      reason: 'never_published',
      currentContentHash: ctx.currentContentHash,
      publishedContentHash: null,
      engineVersion: ctx.engineVersion,
      publishedEngineVersion: ctx.publishedEngineVersion,
      checkedAt: ctx.nowIso,
    };
  }
  if (ctx.publishedContentHash !== ctx.currentContentHash) {
    return {
      needsRebuild: true,
      reason: 'content_changed',
      currentContentHash: ctx.currentContentHash,
      publishedContentHash: ctx.publishedContentHash,
      engineVersion: ctx.engineVersion,
      publishedEngineVersion: ctx.publishedEngineVersion,
      checkedAt: ctx.nowIso,
    };
  }
  if (ctx.publishedEngineVersion !== ctx.engineVersion) {
    return {
      needsRebuild: true,
      reason: 'engine_updated',
      currentContentHash: ctx.currentContentHash,
      publishedContentHash: ctx.publishedContentHash,
      engineVersion: ctx.engineVersion,
      publishedEngineVersion: ctx.publishedEngineVersion,
      checkedAt: ctx.nowIso,
    };
  }
  return {
    needsRebuild: false,
    reason: 'up_to_date',
    currentContentHash: ctx.currentContentHash,
    publishedContentHash: ctx.publishedContentHash,
    engineVersion: ctx.engineVersion,
    publishedEngineVersion: ctx.publishedEngineVersion,
    checkedAt: ctx.nowIso,
  };
}

/**
 * Canonical Book Intermediate Representation (Book IR).
 * Every publishing output format (Portrait PDF, Landscape PDF, EPUB 3.0) compiles
 * from this single IR so there is zero divergence between formats.
 */
export interface BookIrCitationRef {
  readonly index: number;
  readonly sourceId: string;
  readonly title: string;
  readonly author?: string | undefined;
  readonly date?: string | undefined;
  readonly url?: string | undefined;
  /** Evidence-Explained formatted plain text citation. */
  readonly formattedText?: string | undefined;
  /** Evidence-Explained formatted citation HTML with `<em>...</em>` around published titles. */
  readonly formattedHtml?: string | undefined;
}

export interface BookIrEventItem {
  readonly id: string;
  readonly kind: string;
  readonly dateLabel: string;
  readonly sortYear: number | null;
  readonly placeName?: string | undefined;
  readonly description?: string | undefined;
  /** Clean typographized archival event title without redundant place duplication. */
  readonly titleLabel?: string | undefined;
  /** Clean locality suffix displayed when not already embedded in `titleLabel`. */
  readonly placeLabel?: string | undefined;
  readonly confidenceTier?: 'confirmed' | 'inferred' | 'possible' | undefined;
  readonly confidenceLabel?: 'Confirmed' | 'Inferred' | 'Possible' | undefined;
  readonly citationIndices: readonly number[];
  /** Linked place ID plus ancestor county/state place IDs for page-exact Gazetteer/Index hits. */
  readonly placeIds?: readonly string[] | undefined;
  /** Participating in-scope relative IDs mentioned on this event row. */
  readonly participantPersonIds?: readonly string[] | undefined;
}

export interface BookIrMediaItem {
  readonly id: string;
  readonly file: string;
  readonly title: string;
  readonly caption?: string | undefined;
  readonly dateLabel?: string | undefined;
  readonly placeName?: string | undefined;
  readonly provenance?: string | undefined;
  readonly kind?: string | undefined;
  readonly personIds: readonly string[];
}

export type BookIrInlineRun =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly bold?: boolean | undefined;
      readonly italic?: boolean | undefined;
    }
  | {
      readonly kind: 'cite';
      readonly citationIndices: readonly number[];
    }
  | {
      readonly kind: 'fig-callout';
      readonly text: string;
      readonly figNums?: readonly number[] | undefined;
    };

export interface BookIrNarrativeBlock {
  readonly kind: 'heading' | 'paragraph' | 'blockquote';
  readonly plainText: string;
  readonly runs: readonly BookIrInlineRun[];
  readonly dropCap?: boolean | undefined;
  readonly mentionedPlaceIds?: readonly string[] | undefined;
  readonly mentionedPersonIds?: readonly string[] | undefined;
}

export interface BookIrCropInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface BookIrInlineExhibit {
  readonly figNum: number;
  readonly mediaId: string;
  readonly file: string;
  readonly placement: 'rail' | 'opener-main' | 'continuation';
  readonly afterBlockIndex?: number | undefined;
  readonly layout: 'portrait-card' | 'landscape-card' | 'panoramic-strip';
  readonly aspectRatio: number;
  readonly footnoteNums: readonly number[];
  readonly provenanceLine: string;
  readonly caption: string;
  readonly needsNegativeCrop?: boolean | undefined;
  readonly cropInsets?: BookIrCropInsets | undefined;
}

export interface BookIrKinLink {
  readonly personId: string;
  readonly displayName: string;
  readonly lifespan?: string | undefined;
  readonly marriageDateLabel?: string | undefined;
  readonly numeral?: string | undefined;
  readonly isAdoptive?: boolean | undefined;
  readonly isLiving?: boolean | undefined;
  readonly coParentLabel?: string | undefined;
  readonly inScope: boolean;
  readonly registerNumber?: string | undefined;
  readonly volumeNumber?: number | undefined;
  readonly continuedFromCitation?: string | undefined;
}

export interface BookIrDescentStep {
  readonly personId: string;
  readonly shortName: string;
}

export interface BookIrTwoHopGroup {
  readonly label: 'Parents-in-law (2-Hop)' | 'Grandparents (2-Hop)';
  readonly links: readonly BookIrKinLink[];
}

export interface BookIrLineageContext {
  readonly kickerLabel: string;
  readonly summaryText: string;
  readonly summarySegments?: readonly BookIrStubSegment[] | undefined;
  readonly anchorPersonId?: string | undefined;
  readonly descentTrail?: readonly BookIrDescentStep[] | undefined;
  readonly twoHopRelatives?: BookIrTwoHopGroup | undefined;
}

/**
 * Strictly minimal living-member entry for Private Family Editions only (Tier 2 policy).
 * Carries ONLY name, birth year, generation/branch label, and kinship links.
 * Zero essays, portraits, scans, exact birthdates, addresses, or private events.
 */
export interface BookIrLivingRelativeEntry {
  readonly id: string;
  readonly displayName: string;
  readonly givenName: string;
  readonly surname: string;
  readonly birthYear: number | null;
  readonly generationNumber?: number | undefined;
  readonly generationRoman?: string | undefined;
  readonly branchLabel?: string | undefined;
  readonly parents: readonly BookIrKinLink[];
  readonly spouses: readonly BookIrKinLink[];
  readonly children: readonly BookIrKinLink[];
  readonly siblings: readonly BookIrKinLink[];
}

export interface BookIrStubSegment {
  readonly text: string;
  readonly bold?: boolean | undefined;
  readonly italic?: boolean | undefined;
  readonly middot?: boolean | undefined;
  readonly personRefId?: string | undefined;
  readonly personInScope?: boolean | undefined;
}

export interface BookIrStubContext {
  readonly leadSegments?: readonly BookIrStubSegment[] | undefined;
  readonly rows: readonly {
    readonly label: string;
    readonly segments: readonly BookIrStubSegment[];
    readonly placeIds?: readonly string[] | undefined;
  }[];
  readonly citedSources: readonly {
    readonly citationNum: number | null;
    readonly formattedText: string;
    readonly formattedHtml: string;
  }[];
  readonly archivalScans: readonly string[];
  readonly scanPlaceIds?: readonly string[] | undefined;
  readonly scanPersonIds?: readonly string[] | undefined;
}

export interface BookIrExhibitionPlateCard {
  readonly plateNumber: number;
  readonly mediaId: string;
  readonly file: string;
  readonly title: string;
  readonly context: string;
  readonly metaLine: string;
  readonly rightsLine: string;
  readonly needsNegativeCrop?: boolean | undefined;
  readonly cropInsets?: BookIrCropInsets | undefined;
  readonly maxHeightIn?: number | undefined;
  readonly mentionedPersonIds?: readonly string[] | undefined;
  readonly mentionedPlaceIds?: readonly string[] | undefined;
}

export interface BookIrFrontispiece {
  readonly mediaId: string;
  readonly file: string;
  readonly caption: string;
  readonly metaParts: readonly string[];
  readonly linkedPersonId?: string | undefined;
  readonly maxWidthIn: number;
  readonly cropBottomLabel?: boolean | undefined;
  readonly cropInsets?: BookIrCropInsets | undefined;
}

export interface BookIrPreface {
  readonly heading: string;
  readonly subtitle: string;
  readonly openingParagraph: string;
  readonly privacyParagraph: string;
  readonly conventionsBody: string;
  readonly gpsBody: string;
  readonly inventoryRows: readonly {
    readonly category: string;
    readonly count: number;
  }[];
  readonly confidenceTiers: readonly {
    readonly tier: 'confirmed' | 'inferred' | 'possible';
    readonly label: string;
    readonly description: string;
  }[];
}

export interface BookIrOverviewMilestone {
  readonly id: string;
  readonly year: string;
  readonly body: string;
  readonly placeLabel?: string | undefined;
}

export interface BookIrOverview {
  readonly heading: string;
  readonly subtitle: string;
  readonly timelineSvgByTrim: Readonly<Record<string, string>>;
  readonly milestonesByTrim: Readonly<Record<string, readonly BookIrOverviewMilestone[]>>;
}

export interface BookIrPedigreePlate {
  readonly plateId: string;
  readonly heading: string;
  readonly subtitle: string;
  readonly chartCodes: readonly string[];
  readonly svg: string;
}

export interface BookIrMigrationAtlas {
  readonly heading: string;
  readonly subtitle: string;
  readonly stopCount: number;
  readonly geolocatedPlaceCount: number;
  readonly segmentCount: number;
  readonly svg: string;
  readonly stopNumberByPlaceId: Readonly<Record<string, number>>;
  readonly stopColorByPlaceId: Readonly<Record<string, string>>;
}

export interface BookIrIndexTarget {
  readonly term: string;
  readonly category: 'person' | 'place';
  readonly letter: string;
  readonly sortKey: string;
  readonly principalPersonId?: string | undefined;
  readonly principalPersonIds?: readonly string[] | undefined;
  readonly livingLedgerPersonId?: string | undefined;
  readonly principalPlaceId?: string | undefined;
  readonly mentioningPersonIds: readonly string[];
}

export interface BookIrQuickFinderEntry {
  readonly personId: string;
  readonly displayName: string;
  readonly relationLabel: string;
  readonly lifespan?: string | undefined;
  readonly registerNumber: string;
  readonly volumeNumber: number;
  readonly isLiving?: boolean | undefined;
}

export interface BookIrQuickFinderGroup {
  readonly heading: string;
  readonly entries: readonly BookIrQuickFinderEntry[];
}

export interface BookIrQuickFinder {
  readonly heading: string;
  readonly subtitle: string;
  readonly focalCoupleLabel: string;
  readonly focalPersonId: string;
  readonly partnerPersonId?: string | undefined;
  readonly groups: readonly BookIrQuickFinderGroup[];
}

export interface BookIrErratumEntry {
  readonly personId: string;
  readonly displayName: string;
  readonly registerNumber: string;
  readonly priorVolumeNumber: number;
  readonly priorEditionYear: number;
  readonly changes: readonly string[];
}

export interface BookIrPersonDossier {
  readonly id: string;
  readonly dossierNumber?: number | undefined;
  /** Canonical NGSQ Modified Register number (for example "1", "1a", "A-4", "45.1", "R-A1", "U-1"). */
  readonly registerNumber?: string | undefined;
  /** Distinguishes full biographical dossiers from compact Tier 2 inline living family units. */
  readonly entryKind?: 'full_dossier' | 'living_minimal' | undefined;
  /** True when this dossier renders immediately after its partner's entry (for example #1a or #5a). */
  readonly isInlinePartner?: boolean | undefined;
  readonly partnerOfPersonId?: string | undefined;
  /** Format-independent continuation bridge (for example "Continued from Vol. II, no. 33"). */
  readonly continuationCitation?: string | undefined;
  readonly continuationCategory?: 'completion' | 'carry_forward' | 'new_generation' | 'errata' | undefined;
  readonly errataNotes?: readonly string[] | undefined;
  /** Optional NEHGS backward pre-progenitor generation superscript (for example "A", "B", "C"). */
  readonly preProgenitorSuperscript?: string | undefined;
  readonly generationNumber?: number | undefined;
  readonly generationRoman?: string | undefined;
  readonly displayName: string;
  readonly sortName: string;
  readonly indexName?: string | undefined;
  readonly lifespan: string;
  readonly birthYear: number | null;
  readonly deathYear: number | null;
  readonly birthDateLabel?: string | undefined;
  readonly birthPlace?: string | undefined;
  readonly deathDateLabel?: string | undefined;
  readonly deathPlace?: string | undefined;
  readonly vitalBirthLabel?: string | undefined;
  readonly vitalDeathLabel?: string | undefined;
  readonly vitalBirthLine?: string | undefined;
  readonly vitalDeathLine?: string | undefined;
  readonly vitalPlaceIds?: readonly string[] | undefined;
  readonly primaryPlaceLabel?: string | undefined;
  readonly parentNames: readonly string[];
  readonly spouseNames: readonly string[];
  readonly childNames: readonly string[];
  readonly kinship?:
    | {
        readonly parents: readonly BookIrKinLink[];
        readonly spouses: readonly BookIrKinLink[];
        readonly children: readonly BookIrKinLink[];
        readonly siblings?: readonly BookIrKinLink[] | undefined;
        readonly halfSiblings?: readonly BookIrKinLink[] | undefined;
      }
    | undefined;
  readonly lineageContext?: BookIrLineageContext | undefined;
  readonly portraitMediaId?: string | undefined;
  readonly portraitFile?: string | undefined;
  readonly portraitCaption?: string | undefined;
  readonly portraitProvenance?: string | undefined;
  readonly portraitCropInsets?: BookIrCropInsets | undefined;
  readonly portraitMaxWidthIn?: number | undefined;
  /** Full, untruncated biography paragraphs (never capped by an arbitrary page count). */
  readonly biographyParagraphs: readonly string[];
  /** Optional editorial subhead when primary narrative title differs from the subject's name. */
  readonly narrativeLeadTitle?: string | undefined;
  /** Rich structured narrative blocks (headings, blockquotes, paragraphs, citations, fig callouts). */
  readonly narrativeBlocks?: readonly BookIrNarrativeBlock[] | undefined;
  /** Primary-source proof photos, census scans, patents, and headstones embedded inside the biography. */
  readonly inlineExhibits?: readonly BookIrInlineExhibit[] | undefined;
  /** Grounded archival kinship & record ledger for sparse stub individuals without prose narratives. */
  readonly stubContext?: BookIrStubContext | undefined;
  /** Per-person museum exhibition plates for additional non-cameo, non-inline photographs. */
  readonly personExhibitionPlates?: readonly BookIrExhibitionPlateCard[] | undefined;
  readonly events: readonly BookIrEventItem[];
  readonly media: readonly BookIrMediaItem[];
  readonly citationIndices: readonly number[];
  readonly estimatedLines: number;
}

export interface BookIrChapter {
  readonly id: string;
  readonly number: number;
  readonly romanNumeral?: string | undefined;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly yearSpan?: string | undefined;
  readonly sectionKind?:
    | 'ancestral'
    | 'descendant'
    | 'unplaced'
    | 'continuation_completions'
    | 'continuation_carry_forward'
    | 'continuation_new_generations'
    | 'continuation_errata'
    | 'legacy'
    | undefined;
  readonly trackPrefix?: string | undefined;
  readonly registerRangeLabel?: string | undefined;
  readonly errataEntries?: readonly BookIrErratumEntry[] | undefined;
  readonly people: readonly BookIrPersonDossier[];
}

export interface BookIrGazetteerEntry {
  readonly id: string;
  readonly name: string;
  readonly fullName?: string | undefined;
  readonly placeTypeLabel?: string | undefined;
  readonly coordinatesLabel?: string | undefined;
  readonly stopNumber?: number | undefined;
  readonly stopColor?: string | undefined;
  readonly thumbnailFile?: string | undefined;
  readonly thumbnailCaption?: string | undefined;
  readonly thumbnailCropInsets?: BookIrCropInsets | undefined;
  readonly summary?: string | undefined;
  readonly latitude?: number | undefined;
  readonly longitude?: number | undefined;
  readonly linkedPeopleCount: number;
  readonly linkedPersonIds?: readonly string[] | undefined;
}

export interface BookIrRecipeIngredient {
  readonly quantity: string;
  readonly unit: string;
  readonly item: string;
  readonly note?: string | undefined;
  readonly group?: string | undefined;
}

export interface BookIrRecipeStep {
  readonly number: number;
  readonly instruction: string;
  readonly note?: string | undefined;
}

export interface BookIrRecipeItem {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly storyParagraphs?: readonly string[] | undefined;
  readonly course: string;
  readonly courseLabel: string;
  readonly sourceEra?: string | undefined;
  readonly servings?: string | undefined;
  readonly prepMinutes?: number | null | undefined;
  readonly cookMinutes?: number | null | undefined;
  readonly provenanceNote?: string | undefined;
  /** Deceased ancestor attribution only; living people are always redacted to undefined. */
  readonly attributedAncestorId?: string | undefined;
  readonly attributedAncestorName?: string | undefined;
  readonly ingredients: readonly BookIrRecipeIngredient[];
  readonly steps: readonly BookIrRecipeStep[];
  readonly photoFile?: string | undefined;
  readonly photoCaption?: string | undefined;
}

export interface BookIrRecipeGroup {
  readonly id: string;
  readonly romanNumeral: string;
  readonly title: string;
  readonly recipes: readonly BookIrRecipeItem[];
}

export interface BookIrRecipeChapter {
  readonly title: string;
  readonly subtitle: string;
  readonly grouping: 'course' | 'ancestor';
  readonly totalRecipes: number;
  readonly groups: readonly BookIrRecipeGroup[];
}

export interface BookIrVolume {
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly volumeTitle: string;
  readonly yearSpan: string;
  readonly personRangeLabel: string;
  readonly registerRangeLabel?: string | undefined;
  readonly quickFinder?: BookIrQuickFinder | undefined;
  readonly isContinuationVolume?: boolean | undefined;
  readonly continuationFromYear?: number | undefined;
  readonly chapters: readonly BookIrChapter[];
  readonly frontispiece?: BookIrFrontispiece | undefined;
  readonly photoPlates: readonly BookIrMediaItem[];
  readonly galleryPlates?: readonly BookIrExhibitionPlateCard[] | undefined;
  readonly timelineSvgByTrim?: Readonly<Record<string, string>> | undefined;
  readonly pedigreePlatesByTrim?: Readonly<Record<string, readonly BookIrPedigreePlate[]>> | undefined;
  readonly migrationAtlasByTrim?: Readonly<Record<string, BookIrMigrationAtlas>> | undefined;
  readonly livingLedger?: readonly BookIrLivingRelativeEntry[] | undefined;
  readonly recipeChapter?: BookIrRecipeChapter | undefined;
  readonly indexEntries?: readonly BookIrIndexTarget[] | undefined;
  readonly estimatedPages: number;
  readonly personCount: number;
}

export type BookIrDigitalArchiveAccessScope = 'public' | 'private-origin';

export interface BookIrDigitalArchive {
  readonly url: string;
  readonly displayUrl: string;
  readonly accessScope: BookIrDigitalArchiveAccessScope;
}

export interface BookIntermediateRepresentation {
  readonly schemaVersion: typeof BOOK_IR_SCHEMA_VERSION;
  readonly engineVersion: typeof BOOK_TYPST_ENGINE_VERSION;
  readonly contentHash: string;
  readonly title: string;
  readonly subtitle: string;
  readonly familyName: string;
  readonly dedication?: string | undefined;
  readonly edition: 'public' | 'private';
  readonly digitalArchive?: BookIrDigitalArchive | undefined;
  readonly sequencingStrategy?: 'legacy-sections' | 'progenitor' | 'hourglass' | undefined;
  readonly numberingSystem?: 'sequential' | 'ngsq-modified-register' | undefined;
  readonly quickFinder?: BookIrQuickFinder | undefined;
  readonly ledger?: BookLedgerV2 | undefined;
  readonly editionLabel?: string | undefined;
  readonly editionYear?: string | undefined;
  readonly compiledDateLabel?: string | undefined;
  readonly archiveYearSpan?:
    | {
        readonly earliestYear: string;
        readonly latestYear: string;
      }
    | undefined;
  readonly totalGenerations?: number | undefined;
  readonly editorialSummary?: string | undefined;
  readonly generatedAt: string;
  readonly privacyNotice: string;
  readonly stats: {
    readonly includedPeople: number;
    readonly includedLivingPeople?: number | undefined;
    readonly excludedLivingPeople: number;
    readonly includedEvents: number;
    readonly includedPlaces: number;
    readonly includedSources: number;
    readonly includedMedia: number;
    readonly excludedLivingMedia: number;
    readonly includedRecipes?: number | undefined;
  };
  readonly frontispiece?: BookIrFrontispiece | undefined;
  readonly preface?: BookIrPreface | undefined;
  readonly overview?: BookIrOverview | undefined;
  readonly pedigreePlatesByTrim?: Readonly<Record<string, readonly BookIrPedigreePlate[]>> | undefined;
  readonly migrationAtlasByTrim?: Readonly<Record<string, BookIrMigrationAtlas>> | undefined;
  readonly livingLedger?: readonly BookIrLivingRelativeEntry[] | undefined;
  readonly recipeChapter?: BookIrRecipeChapter | undefined;
  readonly indexEntries?: readonly BookIrIndexTarget[] | undefined;
  readonly volumes: readonly BookIrVolume[];
  readonly gazetteer: readonly BookIrGazetteerEntry[];
  readonly endnotes: readonly BookIrCitationRef[];
}
