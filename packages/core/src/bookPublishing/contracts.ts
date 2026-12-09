import { z } from 'zod';

export const BOOK_IR_SCHEMA_VERSION = '2.0.0' as const;
export const BOOK_TYPST_ENGINE_VERSION = '2.0.0' as const;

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
 * Validates a standard 5-field POSIX cron expression (minute hour dom month dow).
 */
export const CronExpressionSchema = z
  .string()
  .trim()
  .refine(
    (value) => {
      const fields = value.split(/\s+/);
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
  targetVersion: z.string().trim().min(1),
  previousVersion: z.string().trim().min(1).nullable().optional(),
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

export const BookPublishedArtifactEntrySchema = z.object({
  artifactId: z.string().min(1),
  format: z.enum(['portrait-pdf', 'landscape-pdf', 'epub']),
  kind: z.enum(['interior', 'cover', 'epub']),
  volumeNumber: z.number().int().min(1),
  totalVolumes: z.number().int().min(1),
  volumeTitle: z.string().min(1),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  byteLength: z.number().int().min(0),
  pageCount: z.number().int().min(0).optional(),
  sha256: z.string().min(1),
  r2Key: z.string().min(1),
});
export type BookPublishedArtifactEntry = z.infer<typeof BookPublishedArtifactEntrySchema>;

export const BookPublishedManifestSchema = z.object({
  contentHash: z.string().min(1),
  engineVersion: z.string().min(1),
  irSchemaVersion: z.string().min(1),
  publishedAt: z.string().min(1),
  publishedBy: z.string().min(1),
  backendKind: BookBackendKindSchema,
  totalPeople: z.number().int().min(0),
  totalVolumes: z.number().int().min(1),
  artifacts: z.array(BookPublishedArtifactEntrySchema),
});
export type BookPublishedManifest = z.infer<typeof BookPublishedManifestSchema>;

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
}

export interface BookIrEventItem {
  readonly id: string;
  readonly kind: string;
  readonly dateLabel: string;
  readonly sortYear: number | null;
  readonly placeName?: string | undefined;
  readonly description?: string | undefined;
  readonly citationIndices: readonly number[];
}

export interface BookIrMediaItem {
  readonly id: string;
  readonly file: string;
  readonly title: string;
  readonly caption?: string | undefined;
  readonly dateLabel?: string | undefined;
  readonly placeName?: string | undefined;
  readonly personIds: readonly string[];
}

export interface BookIrPersonDossier {
  readonly id: string;
  readonly displayName: string;
  readonly sortName: string;
  readonly lifespan: string;
  readonly birthYear: number | null;
  readonly deathYear: number | null;
  readonly birthDateLabel?: string | undefined;
  readonly birthPlace?: string | undefined;
  readonly deathDateLabel?: string | undefined;
  readonly deathPlace?: string | undefined;
  readonly parentNames: readonly string[];
  readonly spouseNames: readonly string[];
  readonly childNames: readonly string[];
  readonly portraitMediaId?: string | undefined;
  readonly portraitFile?: string | undefined;
  /** Full, untruncated biography paragraphs (never capped by an arbitrary page count). */
  readonly biographyParagraphs: readonly string[];
  readonly events: readonly BookIrEventItem[];
  readonly media: readonly BookIrMediaItem[];
  readonly citationIndices: readonly number[];
  readonly estimatedLines: number;
}

export interface BookIrChapter {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly yearSpan?: string | undefined;
  readonly people: readonly BookIrPersonDossier[];
}

export interface BookIrGazetteerEntry {
  readonly id: string;
  readonly name: string;
  readonly summary?: string | undefined;
  readonly latitude?: number | undefined;
  readonly longitude?: number | undefined;
  readonly linkedPeopleCount: number;
}

export interface BookIrVolume {
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly volumeTitle: string;
  readonly yearSpan: string;
  readonly personRangeLabel: string;
  readonly chapters: readonly BookIrChapter[];
  readonly photoPlates: readonly BookIrMediaItem[];
  readonly estimatedPages: number;
  readonly personCount: number;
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
  readonly generatedAt: string;
  readonly privacyNotice: string;
  readonly stats: {
    readonly includedPeople: number;
    readonly excludedLivingPeople: number;
    readonly includedEvents: number;
    readonly includedPlaces: number;
    readonly includedSources: number;
    readonly includedMedia: number;
    readonly excludedLivingMedia: number;
  };
  readonly volumes: readonly BookIrVolume[];
  readonly gazetteer: readonly BookIrGazetteerEntry[];
  readonly endnotes: readonly BookIrCitationRef[];
}
