import {
  type ArchiveBundle,
  BOOK_TYPST_ENGINE_VERSION,
  type BookIntermediateRepresentation,
  type BookPublishingBackend,
  compileArchive,
  evaluateBookBackendChangeCheck,
  extractCollectionsFromSnapshot,
  getMediaPersonIds,
  isPrivateOrReservedIpv4Octets,
  isPrivateOrReservedIpv6,
  type KinloomServerPluginContext,
  type KinloomServerPluginReadonlySettingsContext,
  type KinloomServerPluginStatusContext,
  type KinloomServerPluginVersionUpdatedEvent,
  type PluginSettingScalarValue,
  type PluginSettingsSchema,
  parseIpv4Octets,
  resolveEffectiveLiving,
} from '@kinloom/core';
import { z } from 'zod';
import {
  base64UrlDecodeString,
  base64UrlEncodeBytes,
  base64UrlEncodeString,
  hmacSignBase64Url,
  hmacVerifyBase64Url,
  randomBase64Url,
  sha256Hex,
} from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import { jsonResponse } from '../../http/httpPrimitives.js';
import type { KinloomServerPlugin, KinloomServerPorts } from '../../http/pluginLifecycle.js';
import {
  MEDIA_CONTENT_SECURITY_POLICY,
  PDF_MEDIA_CONTENT_SECURITY_POLICY,
} from '../../http/securityHeaders.js';
import {
  isMediaBlobLinkedToLiving,
  isSafeRelativeMediaKey,
  matchesMagicBytesForMime,
} from '../../services/mediaService.js';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import { createBookBackendControlPlaneRoutes, resolveCachedBookContentHash } from './backendControlPlane.js';
import { parseImageBytesDimensions } from './bookDataModel.js';
import { compileBookIr } from './bookIrCompiler.js';
import { compileArchivalBook } from './compiler.js';
import {
  buildFallbackEpubCoverPngAsync,
  buildShelfCoverSvg,
  type EpubResolvedMediaAsset,
  emitEpubFromBookIrAsync,
} from './epubFromIr.js';
import {
  computeCoverDimensionsOffline,
  computeInteriorGeometry,
  MAX_HARDCOVER_PAGES,
  normalizeBookPageCount,
  resolveLuluPodPackageId,
} from './geometry.js';
import {
  BOOK_PUBLISHING_DATABASE_NAMESPACE,
  BOOK_PUBLISHING_PLUGIN_MIGRATIONS,
  type BookPublishingJobsStore,
  InMemoryBookPublishingJobsStore,
  SqlBookPublishingJobsStore,
} from './jobsStore.js';
import {
  CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE,
  type CloudflareBrowserBinding,
  createCloudflareBrowserBindingPdfRenderer,
  createCloudflareBrowserPdfRenderer,
  isCloudflareBrowserQuickActionBinding,
} from './pdfEngine.js';
import { BookPrivacyError, runBookPrivacyGate } from './privacyGate.js';
import {
  createLuluBookPublisherAdapter,
  createMockBookPublisherAdapter,
  mapLuluStatusToBookPrintJobStatus,
} from './publishers.js';
import {
  type BookPublishingStateStore,
  InMemoryBookPublishingStateStore,
  SqlBookPublishingStateStore,
} from './stateStore.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_ROUTE,
  BOOK_PUBLISHING_COMPILE_ROUTE,
  BOOK_PUBLISHING_ESTIMATE_ROUTE,
  BOOK_PUBLISHING_JOBS_ROUTE,
  BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE,
  BOOK_PUBLISHING_MEMBER_STATUS_ROUTE,
  BOOK_PUBLISHING_PLUGIN_ID,
  BOOK_PUBLISHING_STATUS_ROUTE,
  BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE,
  type BookBindingStyle,
  BookBindingStyleSchema,
  type BookBuildReport,
  type BookDownloadFormat,
  BookDownloadFormatSchema,
  BookEditionSchema,
  type BookPaperStock,
  BookPaperStockSchema,
  type BookPhysicalSpec,
  type BookPrintJobRecord,
  type BookPublisherEnvironment,
  BookPublisherEnvironmentSchema,
  type BookPublisherProvider,
  type BookPublisherProviderId,
  BookPublisherProviderIdSchema,
  BookShippingAddressSchema,
  type BookShippingLevel,
  BookShippingLevelSchema,
  type BookTrimPresetId,
  BookTrimPresetIdSchema,
  type PdfRendererPort,
} from './types.js';
import { type BookVolumePlan, filterBundleForBookVolume, planArchivalBookVolumes } from './volumePlanner.js';

export interface BookPublishingRuntimeConfig {
  readonly publisherProvider: BookPublisherProviderId;
  readonly environment: BookPublisherEnvironment;
  readonly defaultTrimPreset: BookTrimPresetId;
  readonly defaultBinding: BookBindingStyle;
  readonly defaultPaperStock: BookPaperStock;
  readonly defaultShippingLevel: BookShippingLevel;
  readonly contactEmail: string;
  readonly cloudflareAccountId: string;
}

export interface BookPublishingServerPluginOptions {
  /**
   * When false, returns an inert disabled plugin with zero routes, zero settingsSchema,
   * and zero runtime footprint. Defaults to true when explicitly invoked.
   */
  readonly enabled?: boolean;
  readonly defaultProvider?: BookPublisherProviderId;
  readonly defaultEnvironment?: BookPublisherEnvironment;
  readonly defaultTrimPreset?: BookTrimPresetId;
  readonly defaultBinding?: BookBindingStyle;
  readonly defaultPaperStock?: BookPaperStock;
  readonly defaultShippingLevel?: BookShippingLevel;
  readonly defaultContactEmail?: string;
  readonly defaultCloudflareAccountId?: string;
  /** Optional custom PDF renderer override. */
  readonly pdfRenderer?: PdfRendererPort;
  /** Optional native Cloudflare Workers Browser Rendering binding (`env.BROWSER`). */
  readonly browserBinding?: CloudflareBrowserBinding;
  /** Optional custom publisher factory override for tests or custom POD providers. */
  readonly publisherFactory?: (params: {
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: {
      readonly luluClientId: string | null;
      readonly luluClientSecret: string | null;
      readonly luluWebhookSecret: string | null;
    };
  }) => BookPublisherProvider;
  /** Optional fetch implementation forwarded to LuluBookPublisherAdapter. */
  readonly fetchImpl?: typeof fetch;
  /** Secret used to sign expiring artifact capability URLs (defaults to per-instance random secret). */
  readonly artifactSigningSecret?: string;
  /** Lifetime of signed artifact capability tokens in seconds (default: 7200 = 2 hours). */
  readonly artifactTokenTtlSeconds?: number;
  /** Optional pluggable book publishing backend (@kinloom/book-backend-*). */
  readonly bookBackend?: BookPublishingBackend;
  /** Optional factory to build a book publishing backend from saved plugin settings & secrets. */
  readonly bookBackendFactory?: (params: {
    readonly settings: Readonly<Record<string, PluginSettingScalarValue>>;
    readonly secrets: Readonly<Record<string, string | null>>;
    readonly fetchImpl?: typeof fetch | undefined;
  }) => BookPublishingBackend | null;
  /** Optional bearer token for external CI schedulers polling /build-check and uploading to /artifacts/publish. */
  readonly ciPublishToken?: string;
}

export const BOOK_PUBLISHING_MEDIA_ROUTE = '/api/plugins/book-publishing/media';
const DEFAULT_ARTIFACT_TTL_SECONDS = 2 * 60 * 60;
const ARTIFACT_MEDIA_PREFIX = 'plugins/book-publishing/';
const BOOK_RENDER_CACHE_PREFIX = 'plugins/book-publishing/cache/';
const BOOK_RENDER_CACHE_LATEST_KEY = `${BOOK_RENDER_CACHE_PREFIX}latest.json`;
const BOOK_RENDER_CACHE_SCHEMA = 'kinloom-book-render-cache-v1';
const SAFE_ARTIFACT_ID_PATTERN = /^[a-zA-Z0-9_-]{8,80}$/;

interface NormalizedBookRenderSpec {
  readonly title: string;
  readonly subtitle: string;
  readonly dedication: string;
  readonly trimPreset: BookTrimPresetId;
  readonly binding: BookBindingStyle;
  readonly paperStock: BookPaperStock;
  readonly edition: 'public' | 'private';
  readonly includeLiving: boolean;
  readonly allowLivingPortraits: boolean;
  readonly branchId: string;
  readonly rootPersonId: string;
  readonly proofMarks: boolean;
  readonly volumeNumber?: number | undefined;
}

interface CachedBookRenderManifest {
  readonly version: 1;
  readonly contentHash: string;
  readonly compiledAt: string;
  readonly renderer: string;
  readonly spec: NormalizedBookRenderSpec;
  readonly report: BookBuildReport;
  readonly interiorArtifactId: string;
  readonly coverArtifactId: string;
  readonly interiorBytes: number;
  readonly coverBytes: number;
  readonly format?: BookDownloadFormat | undefined;
  readonly epubArtifactId?: string | undefined;
  readonly epubBytes?: number | undefined;
}

const CompileBookRequestSchema = z.object({
  title: z.string().trim().max(160).optional(),
  subtitle: z.string().trim().max(240).optional(),
  dedication: z.string().trim().max(600).optional(),
  trimPreset: BookTrimPresetIdSchema.optional(),
  binding: BookBindingStyleSchema.optional(),
  paperStock: BookPaperStockSchema.optional(),
  edition: BookEditionSchema.optional(),
  includeLiving: z.boolean().optional(),
  allowLivingPortraits: z.boolean().optional(),
  acknowledgeReviewFlags: z.boolean().optional(),
  branchId: z.string().trim().max(80).optional(),
  rootPersonId: z.string().trim().max(80).optional(),
  proofMarks: z.boolean().optional(),
  includeInlineBase64: z.boolean().optional(),
});

const MemberCompileBookRequestSchema = z.object({
  title: z.string().trim().max(160).optional(),
  branchId: z.string().trim().max(80).optional(),
  format: BookDownloadFormatSchema.optional(),
  trimPreset: BookTrimPresetIdSchema.optional(),
  volumeNumber: z.number().int().min(1).max(50).optional(),
});

const EstimateBookRequestSchema = z.object({
  trimPreset: BookTrimPresetIdSchema.optional(),
  binding: BookBindingStyleSchema.optional(),
  paperStock: BookPaperStockSchema.optional(),
  interiorPageCount: z.number().int().min(24).max(800),
  quantity: z.number().int().min(1).max(250).default(1),
  shippingLevel: BookShippingLevelSchema.optional(),
  shippingAddress: BookShippingAddressSchema,
});

const CreatePrintJobRequestSchema = z.object({
  title: z.string().trim().max(160).optional(),
  subtitle: z.string().trim().max(240).optional(),
  dedication: z.string().trim().max(600).optional(),
  trimPreset: BookTrimPresetIdSchema.optional(),
  binding: BookBindingStyleSchema.optional(),
  paperStock: BookPaperStockSchema.optional(),
  edition: BookEditionSchema.optional(),
  includeLiving: z.boolean().optional(),
  allowLivingPortraits: z.boolean().optional(),
  acknowledgeReviewFlags: z.boolean().optional(),
  branchId: z.string().trim().max(80).optional(),
  rootPersonId: z.string().trim().max(80).optional(),
  quantity: z.number().int().min(1).max(250).default(1),
  shippingLevel: BookShippingLevelSchema.optional(),
  shippingAddress: BookShippingAddressSchema,
  contactEmail: z.string().trim().pipe(z.email()).optional(),
  confirmProduction: z.boolean().optional(),
});

const LuluWebhookPayloadSchema = z.object({
  topic: z.string().optional(),
  data: z
    .object({
      id: z.union([z.number(), z.string()]).transform((v) => String(v)),
      status: z
        .union([
          z.string(),
          z.object({
            name: z.string(),
            message: z.string().optional(),
          }),
        ])
        .optional(),
      line_items: z
        .array(
          z.object({
            tracking_urls: z.array(z.string()).optional(),
          })
        )
        .optional(),
    })
    .optional(),
});

interface ArtifactTokenPayload {
  readonly aid: string;
  readonly exp: number;
  readonly fn: string;
}

function sanitizePdfFilename(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 96);
  if (!cleaned) {
    return 'kinloom-book.pdf';
  }
  if (cleaned.endsWith('.pdf') || cleaned.endsWith('.epub')) {
    return cleaned;
  }
  return `${cleaned}.pdf`;
}

function artifactMediaKey(artifactId: string): string {
  const ext = artifactId.endsWith('_epub') ? '.epub' : '.pdf';
  return `${ARTIFACT_MEDIA_PREFIX}${artifactId}${ext}`;
}

function cacheManifestKey(contentHash: string): string {
  return `${BOOK_RENDER_CACHE_PREFIX}${contentHash}.json`;
}

function cachedArtifactIdsForHash(contentHash: string): {
  readonly interiorArtifactId: string;
  readonly coverArtifactId: string;
  readonly epubArtifactId: string;
} {
  const shortHash = contentHash.slice(0, 24);
  return {
    interiorArtifactId: `cache_${shortHash}_interior`,
    coverArtifactId: `cache_${shortHash}_cover`,
    epubArtifactId: `cache_${shortHash}_epub`,
  };
}

function memberFormatCacheKey(format: BookDownloadFormat): string {
  return `${BOOK_RENDER_CACHE_PREFIX}member_${format}.json`;
}

function memberVolumeCacheKey(format: BookDownloadFormat, branchId: string, volumeNumber: number): string {
  const safeBranch = branchId ? branchId.replace(/[^a-zA-Z0-9_-]/g, '_') : 'all';
  return `${BOOK_RENDER_CACHE_PREFIX}member-volume-${format}-${safeBranch}-v${volumeNumber}.json`;
}

function serializeVolumePlan(plan: BookVolumePlan): Record<string, unknown> {
  return {
    is_multi_volume: plan.isMultiVolume,
    total_volumes: plan.totalVolumes,
    total_people_count: plan.totalPeopleCount,
    total_estimated_pages: plan.totalEstimatedPages,
    max_volume_pages: plan.maxVolumePages,
    volumes: plan.volumes.map((v) => ({
      volume_number: v.volumeNumber,
      total_volumes: v.totalVolumes,
      roman_numeral: v.romanNumeral,
      volume_key: v.volumeKey,
      title: v.title,
      subtitle: v.subtitle,
      people_count: v.peopleCount,
      cited_sources_count: v.citedSourcesCount,
      media_count: v.mediaCount,
      estimated_pages: v.estimatedPages,
      segments: v.segments.map((seg) => ({
        chapter_id: seg.chapterId,
        chapter_title: seg.chapterTitle,
        part_index: seg.partIndex,
        part_count: seg.partCount,
        label: seg.label,
        people_count: seg.peopleCount,
        year_span: seg.yearSpan,
        first_person_name: seg.firstPersonName,
        last_person_name: seg.lastPersonName,
      })),
    })),
  };
}

const MEDIA_PROBE_CONCURRENCY = 6;
const EPUB_IR_RENDERER_KIND = 'kinloom-epub3-ir-v2';
const EPUB_MEDIA_MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MiB per embedded image in Worker hydration
const EPUB_MEDIA_MAX_TOTAL_BYTES = 24 * 1024 * 1024; // 24 MiB total media budget per on-demand EPUB
const EPUB_COVER_WIDTH_PX = 600;
const EPUB_COVER_HEIGHT_PX = 900;
const EPUB_COVER_RASTERIZE_TIMEOUT_MS = 5_000;

function isValidPngSignature(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

async function rasterizeEpubCoverWithTimeout(
  rasterizer: NonNullable<KinloomServerPorts['ogImageRasterizer']>,
  svg: string
): Promise<Uint8Array | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), EPUB_COVER_RASTERIZE_TIMEOUT_MS);
  });
  try {
    const rendered = await Promise.race([
      rasterizer.rasterizeSvgToPng(svg, {
        width: EPUB_COVER_WIDTH_PX,
        height: EPUB_COVER_HEIGHT_PX,
      }),
      timeoutPromise,
    ]);
    return rendered && isValidPngSignature(rendered) ? rendered : null;
  } catch {
    return null;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function readStreamUpToLimit(
  body: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array | null> {
  if (maxBytes <= 0) {
    await body.cancel().catch(() => undefined);
    return null;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let exceeded = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      if (total + value.byteLength > maxBytes) {
        exceeded = true;
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  } finally {
    if (!exceeded) {
      reader.releaseLock();
    } else {
      try {
        reader.releaseLock();
      } catch {
        // Reader may already be released after cancel.
      }
    }
  }
  if (total === 0) {
    return null;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function buildEpubBuildReportFromIr(params: {
  readonly ir: BookIntermediateRepresentation;
  readonly spec: NormalizedBookRenderSpec;
  readonly chapterCount: number;
}): BookBuildReport {
  const { ir, spec, chapterCount } = params;
  const pageCount = Math.max(1, chapterCount);
  const clampedPrintPageCount = Math.max(24, Math.min(MAX_HARDCOVER_PAGES, pageCount));
  const physicalSpec: BookPhysicalSpec = {
    trimPreset: spec.trimPreset,
    binding: spec.binding,
    paperStock: spec.paperStock,
    interiorPageCount: clampedPrintPageCount,
  };
  const interiorGeometry = computeInteriorGeometry(physicalSpec);
  const coverDimensions = computeCoverDimensionsOffline(physicalSpec);
  let runningPage = 1;
  const chapters = ir.volumes.flatMap((vol) =>
    vol.chapters.map((ch) => {
      const startPage = runningPage;
      runningPage += 1;
      const mediaCount = ch.people.reduce((sum, p) => sum + (p.portraitFile ? 1 : 0) + p.media.length, 0);
      return {
        id: ch.id,
        title: ch.title,
        startPage,
        personCount: ch.people.length,
        mediaCount,
      };
    })
  );
  return {
    title: ir.title,
    subtitle: ir.subtitle,
    familyName: ir.familyName,
    edition: ir.edition,
    colophonNotice: ir.privacyNotice,
    generatedAt: ir.generatedAt,
    scope: {
      branchId: spec.branchId || null,
      rootPersonId: spec.rootPersonId || null,
    },
    counts: {
      includedPeople: ir.stats.includedPeople,
      excludedLivingPeople: ir.stats.excludedLivingPeople,
      includedEvents: ir.stats.includedEvents,
      includedPlaces: ir.stats.includedPlaces,
      includedSources: ir.stats.includedSources,
      includedMedia: ir.stats.includedMedia,
      excludedLivingMedia: ir.stats.excludedLivingMedia,
      includedNarratives: 0,
      rawContentPages: pageCount,
      paddingPages: 0,
      finalPageCount: pageCount,
    },
    spec: {
      trimPreset: spec.trimPreset,
      binding: spec.binding,
      paperStock: spec.paperStock,
      interiorPageCount: pageCount,
    },
    interiorGeometry,
    coverDimensions,
    chapters,
    imageAudits: [],
    warnings: [],
    privacy: {
      edition: ir.edition,
      livingPeopleExcluded: ir.stats.excludedLivingPeople,
      livingMediaExcluded: ir.stats.excludedLivingMedia,
      reviewFlagsDetected: 0,
      reviewFlagsAcknowledged: true,
    },
  };
}

interface MemberCompileProgressEvent {
  readonly type: 'progress';
  readonly stage:
    | 'checking_cache'
    | 'preparing_media'
    | 'typesetting'
    | 'rendering_interior'
    | 'rendering_cover'
    | 'saving';
  readonly percent: number;
  readonly message: string;
  readonly completed?: number | undefined;
  readonly total?: number | undefined;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const runners = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item !== undefined) {
        await worker(item, current);
      }
    }
  });
  await Promise.all(runners);
}

function wrapBookRenderError(
  stage: string,
  err: unknown,
  pageCountHint?: number,
  volumeTitle?: string
): KinloomHttpError {
  if (err instanceof KinloomHttpError) {
    return err;
  }
  const rawMessage = err instanceof Error ? err.message : String(err);
  const compact = rawMessage.replace(/\s+/g, ' ').trim().slice(0, 260);
  if (/\b429\b|rate limit|too many requests/i.test(compact)) {
    return new KinloomHttpError(
      429,
      'PDF_RENDERER_BUSY',
      'The PDF rendering service is temporarily busy. Please wait a few seconds and try again.'
    );
  }
  if (/timeout|timed out|\b504\b|\b408\b|navigation timeout/i.test(compact)) {
    const editionLabel = volumeTitle
      ? `${volumeTitle} (${pageCountHint}-page volume)`
      : `This ${pageCountHint}-page edition`;
    const sizeHint =
      pageCountHint && pageCountHint >= 200
        ? ` ${editionLabel} is very large—try selecting a single Family Branch or downloading the Kindle EPUB 3.0 edition instead.`
        : ' Please try again, or select a single Family Branch or Kindle EPUB 3.0.';
    return new KinloomHttpError(
      504,
      'PDF_RENDER_TIMEOUT',
      `Book generation timed out while ${stage}.${sizeHint}`
    );
  }
  if (/\b413\b|payload too large|entity too large|memory|out of memory|oom/i.test(compact)) {
    const subject = volumeTitle ?? 'This complete archive';
    return new KinloomHttpError(
      413,
      'BOOK_TOO_LARGE',
      `${subject} exceeded the single-request PDF render limit while ${stage}. Try selecting a single Family Branch or downloading the Kindle EPUB 3.0 edition.`
    );
  }
  return new KinloomHttpError(
    502,
    'PDF_RENDER_FAILED',
    `Could not finish ${stage}: ${compact || 'unexpected renderer error'}`
  );
}

function isPortraitTrimPreset(trimPreset: BookTrimPresetId): boolean {
  return trimPreset === 'quarto-8.5x11' || trimPreset === 'trade-6x9';
}

function inferDownloadFormatFromTrimPreset(trimPreset: BookTrimPresetId): BookDownloadFormat {
  return isPortraitTrimPreset(trimPreset) ? 'portrait-pdf' : 'landscape-pdf';
}

function resolveMemberTrimPresetForFormat(
  format: BookDownloadFormat | undefined,
  explicitTrimPreset: BookTrimPresetId | undefined,
  fallbackTrimPreset: BookTrimPresetId
): BookTrimPresetId {
  if (format === 'portrait-pdf') {
    return explicitTrimPreset && isPortraitTrimPreset(explicitTrimPreset)
      ? explicitTrimPreset
      : 'quarto-8.5x11';
  }
  if (format === 'landscape-pdf') {
    return explicitTrimPreset && !isPortraitTrimPreset(explicitTrimPreset)
      ? explicitTrimPreset
      : 'us-letter-landscape';
  }
  if (format === 'epub') return 'quarto-8.5x11';
  return explicitTrimPreset ?? fallbackTrimPreset;
}

function normalizeBookRenderSpec(
  input: {
    readonly title?: string | undefined;
    readonly subtitle?: string | undefined;
    readonly dedication?: string | undefined;
    readonly trimPreset?: BookTrimPresetId | undefined;
    readonly binding?: BookBindingStyle | undefined;
    readonly paperStock?: BookPaperStock | undefined;
    readonly edition?: 'public' | 'private' | undefined;
    readonly includeLiving?: boolean | undefined;
    readonly allowLivingPortraits?: boolean | undefined;
    readonly branchId?: string | undefined;
    readonly rootPersonId?: string | undefined;
    readonly proofMarks?: boolean | undefined;
  },
  config: BookPublishingRuntimeConfig
): NormalizedBookRenderSpec {
  const edition = input.edition ?? 'public';
  return {
    title: input.title?.trim() ?? '',
    subtitle: input.subtitle?.trim() ?? '',
    dedication: input.dedication?.trim() ?? '',
    trimPreset: input.trimPreset ?? config.defaultTrimPreset,
    binding: input.binding ?? config.defaultBinding,
    paperStock: input.paperStock ?? config.defaultPaperStock,
    edition,
    includeLiving: edition === 'private' ? input.includeLiving === true : false,
    allowLivingPortraits: input.allowLivingPortraits === true,
    branchId: input.branchId?.trim() ?? '',
    rootPersonId: input.rootPersonId?.trim() ?? '',
    proofMarks: input.proofMarks === true,
  };
}

async function computeBookContentHash(params: {
  readonly bundle: {
    readonly people: readonly unknown[];
    readonly events: readonly unknown[];
    readonly places: readonly unknown[];
    readonly sources: readonly unknown[];
    readonly kinship: readonly unknown[];
    readonly media?: readonly unknown[] | undefined;
    readonly narratives?: readonly unknown[] | undefined;
  };
  readonly siteConfig: {
    readonly site: {
      readonly title: string;
      readonly familyName: string;
      readonly description?: string | undefined;
    };
    readonly branches: readonly { readonly id: string; readonly label: string }[];
  };
  readonly spec: NormalizedBookRenderSpec;
  readonly rendererKind: string;
}): Promise<string> {
  const payload = {
    schema: BOOK_RENDER_CACHE_SCHEMA,
    serverVersion: KINLOOM_SERVER_VERSION,
    renderer: params.rendererKind,
    site: {
      title: params.siteConfig.site.title,
      familyName: params.siteConfig.site.familyName,
      description: params.siteConfig.site.description ?? '',
      branches: params.siteConfig.branches.map((b) => ({ id: b.id, label: b.label })),
    },
    spec: params.spec,
    archive: {
      people: params.bundle.people,
      events: params.bundle.events,
      places: params.bundle.places,
      sources: params.bundle.sources,
      kinship: params.bundle.kinship,
      media: params.bundle.media ?? [],
      narratives: params.bundle.narratives ?? [],
    },
  };
  return sha256Hex(new TextEncoder().encode(JSON.stringify(payload)));
}

const CONTAINER_ENDPOINT_URL_MAX_LENGTH = 256;

function stripTrailingChar(value: string, char: string): string {
  const targetCode = char.charCodeAt(0);
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === targetCode) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export function validateContainerEndpointUrlSetting(value: PluginSettingScalarValue): string | null {
  if (value === null || typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length > CONTAINER_ENDPOINT_URL_MAX_LENGTH) {
    return `Cloudflare Container Endpoint URL must be at most ${CONTAINER_ENDPOINT_URL_MAX_LENGTH} characters.`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'Cloudflare Container Endpoint URL must be a valid absolute HTTPS URL.';
  }
  if (parsed.protocol !== 'https:') {
    return 'Cloudflare Container Endpoint URL must use the https:// protocol.';
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return 'Cloudflare Container Endpoint URL must not include embedded credentials.';
  }
  if (parsed.search !== '' || parsed.hash !== '' || trimmed.includes('?') || trimmed.includes('#')) {
    return 'Cloudflare Container Endpoint URL must not include a query string or fragment.';
  }

  const rawHostname = parsed.hostname.toLowerCase();
  const isBracketedIpv6 = rawHostname.startsWith('[') && rawHostname.endsWith(']');
  const bareHost = isBracketedIpv6 ? rawHostname.slice(1, -1) : stripTrailingChar(rawHostname, '.');
  if (!bareHost) {
    return 'Cloudflare Container Endpoint URL must include a valid public hostname.';
  }
  if (isBracketedIpv6 || bareHost.includes(':')) {
    return isPrivateOrReservedIpv6(bareHost)
      ? `Cloudflare Container Endpoint URL must not target a private, loopback, or reserved IPv6 address ('${bareHost}').`
      : null;
  }
  const ipv4Octets = parseIpv4Octets(bareHost);
  if (ipv4Octets) {
    return isPrivateOrReservedIpv4Octets(ipv4Octets)
      ? `Cloudflare Container Endpoint URL must not target a private, loopback, link-local, or reserved IPv4 address ('${bareHost}').`
      : null;
  }
  if (
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.internal') ||
    bareHost.endsWith('.local') ||
    !bareHost.includes('.')
  ) {
    return `Cloudflare Container Endpoint URL must target a public multi-label hostname (rejected '${bareHost}').`;
  }
  return null;
}

function buildBookPublishingSettingsSchema(initial: BookPublishingRuntimeConfig): PluginSettingsSchema {
  return {
    title: 'Archival Book Publishing & POD',
    description:
      'Generate print-ready landscape hardcover interior and cover PDFs and submit print-on-demand jobs through Lulu Print API or the offline mock sandbox.',
    sections: [
      {
        id: 'runtime_status',
        title: 'Publishing Runtime Status',
        description: 'Read-only status of the active publisher adapter, PDF renderer, and stored secrets.',
        fields: [
          {
            key: 'active_publisher',
            label: 'Active Publisher Adapter',
            type: 'readonly',
            defaultValue: initial.publisherProvider === 'lulu' ? `lulu-${initial.environment}` : 'mock',
          },
          {
            key: 'pdf_renderer',
            label: 'Active PDF Renderer',
            type: 'readonly',
            defaultValue: 'unconfigured',
          },
          {
            key: 'configured_credentials',
            label: 'Configured Publisher Secrets',
            type: 'readonly',
            defaultValue: 'none stored',
          },
        ],
      },
      {
        id: 'publisher_config',
        title: 'Publisher & Prepress Defaults',
        description: 'Select the print-on-demand provider, sandbox/production mode, and default trim specs.',
        fields: [
          {
            key: 'publisher_provider',
            label: 'Publisher Provider',
            type: 'select',
            required: true,
            defaultValue: initial.publisherProvider,
            options: [
              { value: 'mock', label: 'Offline Mock Sandbox (Dry-Run)' },
              { value: 'lulu', label: 'Lulu Print API' },
            ],
          },
          {
            key: 'environment',
            label: 'Publisher Environment',
            type: 'select',
            required: true,
            defaultValue: initial.environment,
            options: [
              { value: 'sandbox', label: 'Sandbox (api.sandbox.lulu.com)' },
              { value: 'production', label: 'Production (api.lulu.com — Live Paid Orders)' },
            ],
          },
          {
            key: 'default_trim_preset',
            label: 'Default Trim Size',
            type: 'select',
            required: true,
            defaultValue: initial.defaultTrimPreset,
            options: [
              { value: 'us-letter-landscape', label: 'U.S. Letter Landscape (11 × 8.5\u00A0in.)' },
              { value: 'quarto-8.5x11', label: 'Heirloom Quarto (8.5 × 11\u00A0in.)' },
              { value: 'trade-6x9', label: 'U.S. Trade (6 × 9\u00A0in.)' },
              { value: 'a4-landscape', label: 'A4 Landscape (11.69 × 8.27\u00A0in.)' },
              { value: 'photo-10x8-landscape', label: 'Photo Landscape (10 × 8\u00A0in.)' },
              { value: 'small-9x7-landscape', label: 'Small Landscape (9 × 7\u00A0in.)' },
            ],
          },
          {
            key: 'default_binding',
            label: 'Default Hardcover Binding',
            type: 'select',
            required: true,
            defaultValue: initial.defaultBinding,
            options: [
              { value: 'hardcover-casewrap-glossy', label: 'Casewrap Glossy Hardcover' },
              { value: 'hardcover-casewrap-matte', label: 'Casewrap Matte Hardcover' },
            ],
          },
          {
            key: 'default_paper_stock',
            label: 'Default Interior Paper Stock',
            type: 'select',
            required: true,
            defaultValue: initial.defaultPaperStock,
            options: [
              { value: '80lb-coated-white-color', label: '80# Coated White Color (444 PPI)' },
              { value: '60lb-uncoated-white-color', label: '60# Uncoated White Color (380 PPI)' },
            ],
          },
          {
            key: 'default_shipping_level',
            label: 'Default Shipping Speed',
            type: 'select',
            required: true,
            defaultValue: initial.defaultShippingLevel,
            options: [
              { value: 'mail', label: 'Mail' },
              { value: 'ground', label: 'Ground' },
              { value: 'expedited', label: 'Expedited' },
              { value: 'express', label: 'Express' },
            ],
          },
          {
            key: 'contact_email',
            label: 'Publisher Contact Email',
            type: 'string',
            defaultValue: initial.contactEmail,
            placeholder: 'steward@archive.example',
            maxLength: 160,
            helpText: 'Email address receiving order validation and shipping notices from the publisher.',
            validate: (val) => {
              if (val === null || val === '') {
                return null;
              }
              if (typeof val !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val.trim())) {
                return 'Publisher Contact Email must be a valid email address.';
              }
              return null;
            },
          },
        ],
      },
      {
        id: 'publisher_credentials',
        title: 'Publisher Credentials (Write-Only)',
        description:
          'Credentials are stored isolated from non-secret settings, masked in Admin UI, and never returned in plain text.',
        fields: [
          {
            key: 'lulu_client_id',
            label: 'Lulu API Client ID',
            type: 'string',
            secret: true,
            placeholder: 'Enter Lulu API Client Key / ID',
            minLength: 4,
            maxLength: 512,
            helpText: 'Write-only OAuth2 client ID from developers.lulu.com.',
          },
          {
            key: 'lulu_client_secret',
            label: 'Lulu API Client Secret',
            type: 'string',
            secret: true,
            placeholder: 'Enter Lulu API Client Secret',
            minLength: 8,
            maxLength: 512,
            helpText: 'Write-only OAuth2 client secret from developers.lulu.com.',
          },
          {
            key: 'lulu_webhook_secret',
            label: 'Lulu Webhook Signing Secret',
            type: 'string',
            secret: true,
            placeholder: 'Enter Lulu Webhook HMAC Secret',
            minLength: 8,
            maxLength: 512,
            helpText: 'Write-only HMAC-SHA256 secret used to verify Lulu-HMAC-SHA256 webhook signatures.',
          },
          {
            key: 'cloudflare_account_id',
            label: 'Cloudflare Account ID (Browser Rendering)',
            type: 'string',
            defaultValue: initial.cloudflareAccountId,
            placeholder: '32-character Cloudflare Account ID',
            maxLength: 64,
            helpText:
              'Fallback when env.BROWSER (compatibility_date >= "2026-03-24") is not bound in wrangler.jsonc. Used with the Browser Rendering API token to render full museum-grade HTML/CSS hardcover PDFs.',
          },
          {
            key: 'cloudflare_browser_api_token',
            label: 'Cloudflare Browser Rendering API Token',
            type: 'string',
            secret: true,
            placeholder: 'Enter Cloudflare API Token (Browser Rendering - Edit)',
            minLength: 8,
            maxLength: 512,
            helpText:
              'Write-only Cloudflare API token with Browser Rendering permission (used when env.BROWSER is not bound in wrangler.jsonc).',
          },
        ],
      },
      {
        id: 'book_backend_config',
        title: 'Automated Publishing Backend & CI',
        description:
          'Configure the external Typst publishing backend (GitHub Actions, Cloudflare Container, or Static Pipeline) and CI upload credentials.',
        fields: [
          {
            key: 'book_ci_publish_token',
            label: 'Book CI Publish Token',
            type: 'string',
            secret: true,
            placeholder: 'Shared bearer token for CI build-check & R2 artifact publish',
            minLength: 8,
            maxLength: 512,
            helpText:
              'Write-only bearer token used by GitHub Actions or Cloudflare Container to poll /build-check and upload compiled PDFs/EPUBs.',
          },
          {
            key: 'github_owner',
            label: 'GitHub Repository Owner',
            type: 'string',
            defaultValue: '',
            placeholder: 'owner-or-org',
            maxLength: 100,
          },
          {
            key: 'github_repo',
            label: 'GitHub Repository Name',
            type: 'string',
            defaultValue: '',
            placeholder: 'my-family-archive',
            maxLength: 120,
          },
          {
            key: 'github_branch',
            label: 'GitHub Default Branch',
            type: 'string',
            defaultValue: 'main',
            placeholder: 'main',
            maxLength: 120,
          },
          {
            key: 'github_token',
            label: 'GitHub Automation Token',
            type: 'string',
            secret: true,
            placeholder: 'PAT or GitHub App token with actions:write & contents:write',
            minLength: 8,
            maxLength: 512,
          },
          {
            key: 'container_endpoint_url',
            label: 'Cloudflare Container Endpoint URL',
            type: 'url',
            allowedProtocols: ['https:'],
            defaultValue: '',
            placeholder: 'https://book-publisher.example.workers.dev',
            validate: (value) => validateContainerEndpointUrlSetting(value),
          },
          {
            key: 'container_auth_token',
            label: 'Cloudflare Container Auth Token',
            type: 'string',
            secret: true,
            placeholder: 'Bearer token for Cloudflare Container publishing service',
            minLength: 8,
            maxLength: 512,
          },
        ],
      },
    ],
  };
}

function applySettingsValuesToConfig(
  values: Readonly<Record<string, PluginSettingScalarValue>>,
  fallback: BookPublishingRuntimeConfig
): BookPublishingRuntimeConfig {
  const providerParsed = BookPublisherProviderIdSchema.safeParse(values['publisher_provider']);
  const envParsed = BookPublisherEnvironmentSchema.safeParse(values['environment']);
  const trimParsed = BookTrimPresetIdSchema.safeParse(values['default_trim_preset']);
  const bindingParsed = BookBindingStyleSchema.safeParse(values['default_binding']);
  const paperParsed = BookPaperStockSchema.safeParse(values['default_paper_stock']);
  const shippingParsed = BookShippingLevelSchema.safeParse(values['default_shipping_level']);

  return {
    publisherProvider: providerParsed.success ? providerParsed.data : fallback.publisherProvider,
    environment: envParsed.success ? envParsed.data : fallback.environment,
    defaultTrimPreset: trimParsed.success ? trimParsed.data : fallback.defaultTrimPreset,
    defaultBinding: bindingParsed.success ? bindingParsed.data : fallback.defaultBinding,
    defaultPaperStock: paperParsed.success ? paperParsed.data : fallback.defaultPaperStock,
    defaultShippingLevel: shippingParsed.success ? shippingParsed.data : fallback.defaultShippingLevel,
    contactEmail:
      typeof values['contact_email'] === 'string' ? values['contact_email'].trim() : fallback.contactEmail,
    cloudflareAccountId:
      typeof values['cloudflare_account_id'] === 'string'
        ? values['cloudflare_account_id'].trim()
        : fallback.cloudflareAccountId,
  };
}

function resolveActivePublisherLabel(config: BookPublishingRuntimeConfig): string {
  return config.publisherProvider === 'lulu' ? `lulu-${config.environment}` : 'mock';
}

function parseReferenceYear(iso: string): number {
  const yr = Number.parseInt(iso.slice(0, 4), 10);
  return Number.isInteger(yr) && yr >= 1900 ? yr : 2026;
}

/**
 * Optional, strictly off-by-default Kinloom server plugin for archival landscape hardcover
 * book compilation, prepress PDF export, and print-on-demand fulfillment (Lulu Print API + Mock).
 */
const BOOK_PUBLISHING_SERVER_DOCS = {
  id: 'docs-book-publishing-server',
  title: 'Archival Book Publishing (Server)',
  summary:
    'Compiles print-ready family history PDFs with strict living-person privacy gating and publisher export.',
  sections: [
    {
      id: 'compilation',
      heading: 'Print-Ready PDF Compilation',
      markdown:
        'Generates archival book interiors and covers from deceased branch records, narratives, and cited sources with deterministic trim-size geometry.',
    },
    {
      id: 'privacy-gate',
      heading: 'Mandatory Living-Person Privacy Gate',
      markdown:
        'Every book compilation job runs through the privacy gate so living relatives are never included in printed or exported artifacts.',
    },
  ],
} as const;

export function createBookPublishingServerPlugin(
  options: BookPublishingServerPluginOptions = {}
): KinloomServerPlugin {
  if (options.enabled === false) {
    return {
      id: BOOK_PUBLISHING_PLUGIN_ID,
      name: 'Archival Book Publishing (disabled)',
      documentation: BOOK_PUBLISHING_SERVER_DOCS,
      version: KINLOOM_SERVER_VERSION,
      status: 'disabled',
      getStatus: () => ({ status: 'disabled', detail: 'Disabled via plugin options' }),
    };
  }

  const initialConfig: BookPublishingRuntimeConfig = {
    publisherProvider: options.defaultProvider ?? 'mock',
    environment: options.defaultEnvironment ?? 'sandbox',
    defaultTrimPreset: options.defaultTrimPreset ?? 'us-letter-landscape',
    defaultBinding: options.defaultBinding ?? 'hardcover-casewrap-glossy',
    defaultPaperStock: options.defaultPaperStock ?? '80lb-coated-white-color',
    defaultShippingLevel: options.defaultShippingLevel ?? 'ground',
    contactEmail: options.defaultContactEmail ?? '',
    cloudflareAccountId: options.defaultCloudflareAccountId ?? '',
  };
  let runtimeConfig: BookPublishingRuntimeConfig = { ...initialConfig };

  function resolvePdfRenderer(params: {
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: { readonly cloudflareBrowserApiToken: string | null };
    readonly browserBinding?: CloudflareBrowserBinding | undefined;
  }): PdfRendererPort | null {
    if (options.pdfRenderer) {
      return options.pdfRenderer;
    }
    const binding = options.browserBinding ?? params.browserBinding;
    if (isCloudflareBrowserQuickActionBinding(binding)) {
      return createCloudflareBrowserBindingPdfRenderer({ binding });
    }
    const accountId = params.config.cloudflareAccountId.trim();
    const apiToken = params.secrets.cloudflareBrowserApiToken?.trim() ?? '';
    if (accountId && apiToken) {
      return createCloudflareBrowserPdfRenderer({
        accountId,
        apiToken,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
    }
    return null;
  }

  function requirePdfRenderer(params: {
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: { readonly cloudflareBrowserApiToken: string | null };
    readonly browserBinding?: CloudflareBrowserBinding | undefined;
  }): PdfRendererPort {
    const renderer = resolvePdfRenderer(params);
    if (!renderer) {
      const binding = options.browserBinding ?? params.browserBinding;
      if (binding !== undefined) {
        throw new KinloomHttpError(
          503,
          'PDF_RENDERER_NOT_CONFIGURED',
          `env.BROWSER is bound, but env.BROWSER.quickAction('pdf', ...) is unavailable. Set compatibility_date >= "${CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE}" in wrangler.jsonc or add your Cloudflare Account ID and Cloudflare Browser Rendering API Token in Site Administration -> Plugins & Publishing -> Archival Book Publishing.`
        );
      }
      throw new KinloomHttpError(
        503,
        'PDF_RENDERER_NOT_CONFIGURED',
        `Cloudflare Browser Rendering is required to compile print-ready PDFs. Bind "browser": { "binding": "BROWSER" } with compatibility_date >= "${CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE}" in wrangler.jsonc or add your Cloudflare Account ID and Cloudflare Browser Rendering API Token in Site Administration -> Plugins & Publishing -> Archival Book Publishing.`
      );
    }
    return renderer;
  }
  let fallbackRandomSigningSecret: string | null = options.artifactSigningSecret ?? null;
  async function resolveArtifactSigningSecret(
    ctx: Pick<KinloomServerPluginContext, 'derivePluginSigningKey'>
  ): Promise<string> {
    if (options.artifactSigningSecret) {
      return options.artifactSigningSecret;
    }
    if (typeof ctx.derivePluginSigningKey === 'function') {
      return ctx.derivePluginSigningKey('book-artifacts');
    }
    if (fallbackRandomSigningSecret === null) {
      fallbackRandomSigningSecret = randomBase64Url(32);
    }
    return fallbackRandomSigningSecret;
  }
  const artifactTokenTtlSeconds = options.artifactTokenTtlSeconds ?? DEFAULT_ARTIFACT_TTL_SECONDS;

  const settingsSchema = buildBookPublishingSettingsSchema(runtimeConfig);
  const mockPublisherSingleton = createMockBookPublisherAdapter();
  const fallbackJobsStore = new InMemoryBookPublishingJobsStore();

  function resolveJobsStore(ctx: Pick<KinloomServerPluginContext, 'pluginDb'>): BookPublishingJobsStore {
    if (ctx.pluginDb) {
      return new SqlBookPublishingJobsStore(ctx.pluginDb, fallbackJobsStore);
    }
    return fallbackJobsStore;
  }

  async function loadEffectiveConfigAndSecrets(ports: KinloomServerPorts): Promise<{
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: {
      readonly luluClientId: string | null;
      readonly luluClientSecret: string | null;
      readonly luluWebhookSecret: string | null;
      readonly cloudflareBrowserApiToken: string | null;
    };
  }> {
    let config = runtimeConfig;
    let luluClientId: string | null = null;
    let luluClientSecret: string | null = null;
    let luluWebhookSecret: string | null = null;
    let cloudflareBrowserApiToken: string | null = null;

    if (ports.pluginSettingsStore) {
      try {
        const stored = await ports.pluginSettingsStore.getSettings(BOOK_PUBLISHING_PLUGIN_ID);
        if (stored) {
          config = applySettingsValuesToConfig(stored.values, runtimeConfig);
        }
        if (typeof ports.pluginSettingsStore.getSecretValue === 'function') {
          [luluClientId, luluClientSecret, luluWebhookSecret, cloudflareBrowserApiToken] = await Promise.all([
            ports.pluginSettingsStore.getSecretValue(BOOK_PUBLISHING_PLUGIN_ID, 'lulu_client_id'),
            ports.pluginSettingsStore.getSecretValue(BOOK_PUBLISHING_PLUGIN_ID, 'lulu_client_secret'),
            ports.pluginSettingsStore.getSecretValue(BOOK_PUBLISHING_PLUGIN_ID, 'lulu_webhook_secret'),
            ports.pluginSettingsStore.getSecretValue(
              BOOK_PUBLISHING_PLUGIN_ID,
              'cloudflare_browser_api_token'
            ),
          ]);
        }
      } catch {
        // Fall back to in-memory runtime config if settings store is unavailable.
      }
    }

    return {
      config,
      secrets: { luluClientId, luluClientSecret, luluWebhookSecret, cloudflareBrowserApiToken },
    };
  }

  function resolvePublisherProvider(params: {
    readonly config: BookPublishingRuntimeConfig;
    readonly secrets: {
      readonly luluClientId: string | null;
      readonly luluClientSecret: string | null;
      readonly luluWebhookSecret: string | null;
    };
  }): BookPublisherProvider {
    if (options.publisherFactory) {
      return options.publisherFactory(params);
    }
    if (params.config.publisherProvider === 'lulu') {
      if (!params.secrets.luluClientId || !params.secrets.luluClientSecret) {
        throw new KinloomHttpError(
          422,
          'BOOK_PUBLISHER_CREDENTIALS_MISSING',
          'Lulu Print API requires lulu_client_id and lulu_client_secret configured in Admin Plugin Settings.'
        );
      }
      return createLuluBookPublisherAdapter({
        environment: params.config.environment,
        clientId: params.secrets.luluClientId,
        clientSecret: params.secrets.luluClientSecret,
        webhookSecret: params.secrets.luluWebhookSecret ?? undefined,
        fetchImpl: options.fetchImpl,
      });
    }
    return mockPublisherSingleton;
  }

  async function signExistingArtifactToken(params: {
    readonly ctx: KinloomServerPluginContext;
    readonly artifactId: string;
    readonly fileName: string;
    readonly nowMs: number;
  }): Promise<{ readonly artifactId: string; readonly token: string; readonly expiresAtIso: string }> {
    const expiresAtMs = params.nowMs + artifactTokenTtlSeconds * 1000;
    const safeFileName = sanitizePdfFilename(params.fileName);
    const payloadJson = JSON.stringify({
      aid: params.artifactId,
      exp: expiresAtMs,
      fn: safeFileName,
    } satisfies ArtifactTokenPayload);
    const payloadB64 = base64UrlEncodeString(payloadJson);
    const signingKey = await resolveArtifactSigningSecret(params.ctx);
    const sig = await hmacSignBase64Url(signingKey, payloadB64);
    return {
      artifactId: params.artifactId,
      token: `${payloadB64}.${sig}`,
      expiresAtIso: new Date(expiresAtMs).toISOString(),
    };
  }

  async function storeSignedArtifact(params: {
    readonly ctx: KinloomServerPluginContext;
    readonly ports: KinloomServerPorts;
    readonly bytes: Uint8Array;
    readonly fileName: string;
    readonly nowMs: number;
    readonly artifactId?: string | undefined;
  }): Promise<{ readonly artifactId: string; readonly token: string; readonly expiresAtIso: string }> {
    const artifactId = params.artifactId ?? `art_${randomBase64Url(12)}`;
    const sha256 = await sha256Hex(params.bytes);
    const arrayBuffer =
      params.bytes.byteOffset === 0 && params.bytes.byteLength === params.bytes.buffer.byteLength
        ? (params.bytes.buffer as ArrayBuffer)
        : params.bytes.slice().buffer;

    const contentType = params.fileName.endsWith('.epub') ? 'application/epub+zip' : 'application/pdf';
    await params.ports.mediaStore.put({
      key: artifactMediaKey(artifactId),
      body: arrayBuffer,
      contentType,
      sha256,
    });

    return signExistingArtifactToken({
      ctx: params.ctx,
      artifactId,
      fileName: params.fileName,
      nowMs: params.nowMs,
    });
  }

  async function loadCachedRenderManifest(
    ports: KinloomServerPorts,
    manifestKey: string
  ): Promise<CachedBookRenderManifest | null> {
    if (!ports.mediaStore || typeof ports.mediaStore.get !== 'function') {
      return null;
    }
    try {
      const obj = await ports.mediaStore.get(manifestKey);
      if (!obj) {
        return null;
      }
      const raw = (await new Response(obj.body).json()) as Partial<CachedBookRenderManifest> | null;
      const hasValidEpub =
        typeof raw?.epubArtifactId === 'string' && SAFE_ARTIFACT_ID_PATTERN.test(raw.epubArtifactId);
      const hasValidPdfs =
        typeof raw?.interiorArtifactId === 'string' &&
        typeof raw?.coverArtifactId === 'string' &&
        SAFE_ARTIFACT_ID_PATTERN.test(raw.interiorArtifactId) &&
        SAFE_ARTIFACT_ID_PATTERN.test(raw.coverArtifactId);
      if (
        raw?.version !== 1 ||
        typeof raw.contentHash !== 'string' ||
        typeof raw.compiledAt !== 'string' ||
        typeof raw.renderer !== 'string' ||
        (!hasValidPdfs && !hasValidEpub) ||
        !raw.spec ||
        !raw.report
      ) {
        return null;
      }
      if (hasValidEpub && !hasValidPdfs && raw.epubArtifactId) {
        const epubHead = await ports.mediaStore.head(artifactMediaKey(raw.epubArtifactId));
        if (!epubHead.exists) {
          return null;
        }
      } else if (hasValidPdfs && raw.interiorArtifactId && raw.coverArtifactId) {
        const [intHead, covHead] = await Promise.all([
          ports.mediaStore.head(artifactMediaKey(raw.interiorArtifactId)),
          ports.mediaStore.head(artifactMediaKey(raw.coverArtifactId)),
        ]);
        if (!intHead.exists || !covHead.exists) {
          return null;
        }
      }
      return raw as CachedBookRenderManifest;
    } catch {
      return null;
    }
  }

  async function saveCachedRenderManifest(
    ports: KinloomServerPorts,
    manifest: CachedBookRenderManifest,
    saveOptions?: { readonly updateLatestPointer?: boolean }
  ): Promise<void> {
    const bytes = new TextEncoder().encode(JSON.stringify(manifest));
    const sha256 = await sha256Hex(bytes);
    const writes: Promise<void>[] = [
      ports.mediaStore.put({
        key: cacheManifestKey(manifest.contentHash),
        body: new Uint8Array(bytes).buffer,
        contentType: 'application/json',
        sha256,
      }),
    ];
    if (saveOptions?.updateLatestPointer !== false) {
      writes.push(
        ports.mediaStore.put({
          key: BOOK_RENDER_CACHE_LATEST_KEY,
          body: new Uint8Array(bytes).buffer,
          contentType: 'application/json',
          sha256,
        })
      );
    }
    await Promise.all(writes);
  }

  async function verifyArtifactToken(
    ctx: KinloomServerPluginContext,
    ports: KinloomServerPorts,
    token: string,
    nowMs: number
  ): Promise<{ readonly artifactId: string; readonly fileName: string } | null> {
    const parts = token.split('.');
    if (parts.length !== 2) {
      return null;
    }
    const [payloadB64, sig] = parts;
    if (!payloadB64 || !sig) {
      return null;
    }
    const signingKey = await resolveArtifactSigningSecret(ctx);
    const valid = await hmacVerifyBase64Url(signingKey, payloadB64, sig);
    if (!valid) {
      return null;
    }
    const decoded = base64UrlDecodeString(payloadB64);
    if (!decoded) {
      return null;
    }
    let parsed: ArtifactTokenPayload;
    try {
      const raw: unknown = JSON.parse(decoded);
      if (
        typeof raw !== 'object' ||
        raw === null ||
        typeof (raw as Record<string, unknown>)['aid'] !== 'string' ||
        typeof (raw as Record<string, unknown>)['exp'] !== 'number'
      ) {
        return null;
      }
      const rawRec = raw as Record<string, unknown>;
      const aid = rawRec['aid'] as string;
      if (!SAFE_ARTIFACT_ID_PATTERN.test(aid)) {
        return null;
      }
      parsed = {
        aid,
        exp: rawRec['exp'] as number,
        fn: typeof rawRec['fn'] === 'string' ? sanitizePdfFilename(rawRec['fn']) : 'kinloom-book.pdf',
      };
    } catch {
      return null;
    }
    if (nowMs > parsed.exp) {
      if (!parsed.aid.startsWith('cache_') && typeof ports.mediaStore.delete === 'function') {
        try {
          await ports.mediaStore.delete(artifactMediaKey(parsed.aid));
        } catch {
          // Best-effort cleanup of expired ephemeral artifacts (never delete content-hashed cache PDFs).
        }
      }
      return null;
    }
    return { artifactId: parsed.aid, fileName: parsed.fn };
  }

  async function deleteArtifactObjects(
    ports: KinloomServerPorts,
    artifactIds: readonly string[]
  ): Promise<void> {
    if (typeof ports.mediaStore.delete !== 'function' || artifactIds.length === 0) {
      return;
    }
    await Promise.all(
      artifactIds.map(async (id) => {
        try {
          await ports.mediaStore.delete?.(artifactMediaKey(id));
        } catch {
          // Best-effort R2 cleanup on revocation.
        }
      })
    );
  }

  const BOOK_MEDIA_TOKEN_TTL_SECONDS = 600;
  const HEADER_PROBE_BYTES = 65536;

  interface BookMediaTokenClaims {
    readonly key: string;
    readonly includeLiving: boolean;
    readonly exp: number;
  }

  function isValidBookMediaStoreKey(storeKey: string): boolean {
    if (storeKey.startsWith('media/')) {
      return isSafeRelativeMediaKey(storeKey.slice('media/'.length));
    }
    if (storeKey.startsWith('sources/')) {
      return isSafeRelativeMediaKey(storeKey.slice('sources/'.length));
    }
    return false;
  }

  /**
   * Signs a short-lived capability token scoped strictly to one canonical `storeKey`
   * (`media/...` or `sources/...`) and its living-person privacy policy (`includeLiving`).
   */
  async function signBookMediaToken(
    ctx: Pick<KinloomServerPluginContext, 'derivePluginSigningKey'>,
    nowMs: number,
    storeKey: string,
    includeLiving = false
  ): Promise<string> {
    const exp = nowMs + BOOK_MEDIA_TOKEN_TTL_SECONDS * 1000;
    const payload: { p: 'book-media'; exp: number; key: string; includeLiving?: boolean } = {
      p: 'book-media',
      exp,
      key: storeKey,
      ...(includeLiving ? { includeLiving: true } : {}),
    };
    const payloadB64 = base64UrlEncodeString(JSON.stringify(payload));
    const secret = `${await resolveArtifactSigningSecret(ctx)}:book-media`;
    const sig = await hmacSignBase64Url(secret, payloadB64);
    return `${payloadB64}.${sig}`;
  }

  /**
   * Verifies a book media capability token and returns its signed `key` and `includeLiving`
   * claims. Fails closed (`null`) if the signature is invalid, expired, or lacks a bound `key`.
   */
  async function verifyBookMediaToken(
    ctx: Pick<KinloomServerPluginContext, 'derivePluginSigningKey'>,
    token: string,
    nowMs: number
  ): Promise<BookMediaTokenClaims | null> {
    const dot = token.indexOf('.');
    if (dot <= 0 || dot >= token.length - 1) {
      return null;
    }
    const payloadB64 = token.slice(0, dot);
    const providedSig = token.slice(dot + 1);
    const secret = `${await resolveArtifactSigningSecret(ctx)}:book-media`;
    const valid = await hmacVerifyBase64Url(secret, payloadB64, providedSig);
    if (!valid) {
      return null;
    }
    const decoded = base64UrlDecodeString(payloadB64);
    if (!decoded) {
      return null;
    }
    try {
      const parsed = JSON.parse(decoded) as {
        p?: unknown;
        exp?: unknown;
        key?: unknown;
        includeLiving?: unknown;
      };
      if (
        parsed.p !== 'book-media' ||
        typeof parsed.exp !== 'number' ||
        !Number.isFinite(parsed.exp) ||
        nowMs > parsed.exp ||
        typeof parsed.key !== 'string' ||
        parsed.key.length === 0 ||
        (parsed.includeLiving !== undefined && typeof parsed.includeLiving !== 'boolean')
      ) {
        return null;
      }
      return {
        key: parsed.key,
        includeLiving: parsed.includeLiving === true,
        exp: parsed.exp,
      };
    } catch {
      return null;
    }
  }

  const EXT_TO_IMAGE_MIME: Readonly<Record<string, string>> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    svg: 'image/svg+xml',
  };

  function inferImageMimeFromPath(rawPath: string): string {
    const clean = rawPath.split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
    const ext = clean.slice(clean.lastIndexOf('.') + 1);
    return EXT_TO_IMAGE_MIME[ext] ?? '';
  }

  function isDataImageUri(rawPath: string | null | undefined): boolean {
    return typeof rawPath === 'string' && /^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(rawPath.trim());
  }

  function resolveMediaStoreCandidates(rawPath: string, origin: string): string[] {
    const trimmed = rawPath.trim();
    if (!trimmed || /^data:/i.test(trimmed) || /^[/\\]{2}/.test(trimmed)) {
      return [];
    }
    let pathPart = trimmed;
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      if (!/^https?:\/\//i.test(trimmed)) {
        return [];
      }
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        return [];
      }
      if (parsed.origin !== origin || parsed.username || parsed.password) {
        return [];
      }
      pathPart = parsed.pathname;
    }
    const clean = (pathPart.split(/[?#]/, 1)[0] ?? '').replace(/^\/+/, '');
    if (!clean || clean.includes('..')) {
      return [];
    }
    let decoded: string;
    try {
      decoded = clean
        .split('/')
        .map((seg) => decodeURIComponent(seg))
        .join('/');
    } catch {
      return [];
    }
    if (!decoded || decoded.split('/').some((seg) => seg === '..' || seg === '.')) {
      return [];
    }
    return decoded.startsWith('media/') || decoded.startsWith('sources/')
      ? [decoded]
      : [`media/${decoded}`, decoded];
  }

  function encodeMediaKeyPath(storeKey: string): string {
    return storeKey
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
  }

  async function prepareBookMediaForServerRender<
    TBundle extends Awaited<ReturnType<typeof loadArchiveBundleForBook>>,
  >(params: {
    readonly bundle: TBundle;
    readonly ctx: KinloomServerPluginContext;
    readonly ports: KinloomServerPorts;
    readonly nowMs: number;
    readonly includeLiving?: boolean | undefined;
    readonly allowLivingPortraits?: boolean | undefined;
    readonly branchId?: string | undefined;
    readonly onProgress?: ((completed: number, total: number) => void) | undefined;
  }): Promise<{
    readonly bundle: TBundle;
    readonly imageDimensionsByFile: Readonly<
      Record<string, { readonly widthPx: number; readonly heightPx: number }>
    >;
  }> {
    const { bundle, ctx, ports, nowMs, includeLiving, allowLivingPortraits, branchId, onProgress } = params;
    const allowLivingMedia = includeLiving === true && allowLivingPortraits === true;
    const imageDimensionsByFile: Record<string, { readonly widthPx: number; readonly heightPx: number }> = {};
    if (!ports.mediaStore || typeof ports.mediaStore.get !== 'function') {
      return {
        bundle: {
          ...bundle,
          media: (bundle.media ?? []).map((item) =>
            isDataImageUri(item.file) ? item : { ...item, file: '' }
          ),
          people: bundle.people.map((person) =>
            !person.portrait_url || isDataImageUri(person.portrait_url)
              ? person
              : { ...person, portrait_url: null }
          ),
        },
        imageDimensionsByFile,
      };
    }

    const origin = ctx.url.origin;
    const resolvedUrlCache = new Map<string, string | null>();
    const normalizedBranch = branchId?.trim().toLowerCase() ?? '';

    const eligiblePersonIds = new Set<string>();
    for (const person of bundle.people) {
      if (!allowLivingMedia && person.is_living) {
        continue;
      }
      if (normalizedBranch) {
        const pBranch = (person.branch ?? person.lineage_group ?? '').toLowerCase();
        if (pBranch !== normalizedBranch) {
          continue;
        }
      }
      eligiblePersonIds.add(person.id);
    }

    // Collect deduplicated raw paths only for eligible people & their media.
    const uniquePaths: string[] = [];
    const seenPaths = new Set<string>();
    const enqueuePath = (rawPath: string | null | undefined): void => {
      if (!rawPath || isDataImageUri(rawPath) || seenPaths.has(rawPath)) {
        return;
      }
      seenPaths.add(rawPath);
      uniquePaths.push(rawPath);
    };

    for (const person of bundle.people) {
      if (eligiblePersonIds.has(person.id) && person.portrait_url) {
        enqueuePath(person.portrait_url);
      }
    }
    for (const item of bundle.media ?? []) {
      if (item.person_id && !eligiblePersonIds.has(item.person_id)) {
        continue;
      }
      enqueuePath(item.file);
    }

    let completedCount = 0;
    const totalCount = uniquePaths.length;
    if (totalCount > 0) {
      onProgress?.(0, totalCount);
    }

    await runWithConcurrency(uniquePaths, MEDIA_PROBE_CONCURRENCY, async (rawPath) => {
      const candidates = resolveMediaStoreCandidates(rawPath, origin);
      let resolved: string | null = null;
      for (const key of candidates) {
        if (!isValidBookMediaStoreKey(key)) {
          continue;
        }
        try {
          const obj = await ports.mediaStore.get(key, {
            range: { offset: 0, length: HEADER_PROBE_BYTES },
          });
          if (!obj) {
            continue;
          }
          const mime =
            (obj.contentType || inferImageMimeFromPath(key) || '').split(';')[0]?.trim().toLowerCase() ?? '';
          if (!mime.startsWith('image/') || mime === 'image/svg+xml') {
            continue;
          }
          const headerBuf = await new Response(obj.body).arrayBuffer();
          const dims = parseImageBytesDimensions(new Uint8Array(headerBuf));
          const mediaToken = await signBookMediaToken(ctx, nowMs, key, allowLivingMedia);
          const signedUrl = `${origin}${BOOK_PUBLISHING_MEDIA_ROUTE}/${mediaToken}/${encodeMediaKeyPath(key)}`;
          if (dims) {
            const entry = { widthPx: dims.width, heightPx: dims.height };
            imageDimensionsByFile[signedUrl] = entry;
            const baseName = key.split('/').pop();
            if (baseName) {
              imageDimensionsByFile[baseName] = entry;
            }
          }
          resolved = signedUrl;
          break;
        } catch {
          // Try next candidate key.
        }
      }
      resolvedUrlCache.set(rawPath, resolved);
      completedCount += 1;
      if (completedCount === totalCount || completedCount % 6 === 0) {
        onProgress?.(completedCount, totalCount);
      }
    });

    const rewrittenMedia = (bundle.media ?? []).map((item) => {
      if (isDataImageUri(item.file)) {
        return item;
      }
      const signedUrl = item.file ? resolvedUrlCache.get(item.file) : null;
      return signedUrl ? { ...item, file: signedUrl } : { ...item, file: '' };
    });

    const rewrittenPeople = bundle.people.map((person) => {
      if (!person.portrait_url || isDataImageUri(person.portrait_url)) {
        return person;
      }
      const signedUrl = resolvedUrlCache.get(person.portrait_url);
      return signedUrl ? { ...person, portrait_url: signedUrl } : { ...person, portrait_url: null };
    });

    return {
      bundle: {
        ...bundle,
        media: rewrittenMedia,
        people: rewrittenPeople,
      },
      imageDimensionsByFile,
    };
  }

  /**
   * Bounded media hydration for on-demand Book IR EPUB compilation.
   * Fetches eligible raster image bytes directly from `ports.mediaStore.get` for deceased
   * people (and allowed proof media) while enforcing living-person privacy gates and
   * per-image / total memory caps suitable for Cloudflare Workers.
   */
  async function hydrateBookMediaForEpub(params: {
    readonly bundle: ArchiveBundle;
    readonly ctx: KinloomServerPluginContext;
    readonly ports: KinloomServerPorts;
    readonly includeLiving?: boolean | undefined;
    readonly allowLivingPortraits?: boolean | undefined;
    readonly branchId?: string | undefined;
    readonly referenceYear?: number | undefined;
    readonly maxImageBytes?: number | undefined;
    readonly maxTotalBytes?: number | undefined;
    readonly onProgress?: ((completed: number, total: number) => void) | undefined;
  }): Promise<{
    readonly resolveMediaAsset: (mediaFile: string) => EpubResolvedMediaAsset | null;
    readonly imageDimensionsByFile: Readonly<
      Record<string, { readonly widthPx: number; readonly heightPx: number }>
    >;
    readonly hydratedCount: number;
    readonly hydratedBytes: number;
  }> {
    const {
      bundle,
      ctx,
      ports,
      includeLiving,
      allowLivingPortraits,
      branchId,
      referenceYear,
      maxImageBytes = EPUB_MEDIA_MAX_IMAGE_BYTES,
      maxTotalBytes = EPUB_MEDIA_MAX_TOTAL_BYTES,
      onProgress,
    } = params;
    const allowLivingMedia = includeLiving === true && allowLivingPortraits === true;
    const assetsByPath = new Map<string, EpubResolvedMediaAsset>();
    const imageDimensionsByFile: Record<string, { readonly widthPx: number; readonly heightPx: number }> = {};

    if (!ports.mediaStore || typeof ports.mediaStore.get !== 'function') {
      return {
        resolveMediaAsset: () => null,
        imageDimensionsByFile,
        hydratedCount: 0,
        hydratedBytes: 0,
      };
    }

    const origin = ctx.url.origin;
    const normalizedBranch = branchId?.trim().toLowerCase() ?? '';
    const effectiveRefYear =
      referenceYear ?? ctx.siteConfig.privacy.referenceYear ?? parseReferenceYear(ports.clock.nowIso());
    const livingPersonIds = new Set<string>();
    const eligiblePersonIds = new Set<string>();

    for (const person of bundle.people) {
      if (resolveEffectiveLiving(person, ctx.siteConfig.privacy, effectiveRefYear)) {
        livingPersonIds.add(person.id);
        if (!allowLivingMedia) {
          continue;
        }
      }
      if (normalizedBranch) {
        const pBranch = (person.branch ?? person.lineage_group ?? '').toLowerCase();
        if (pBranch !== normalizedBranch) {
          continue;
        }
      }
      eligiblePersonIds.add(person.id);
    }

    const livingEventIds = new Set<string>();
    if (!allowLivingMedia) {
      for (const ev of bundle.events) {
        if (ev.participants.some((pt) => livingPersonIds.has(pt.person_id))) {
          livingEventIds.add(ev.id);
        }
      }
    }

    const uniquePaths: string[] = [];
    const seenPaths = new Set<string>();
    const enqueuePath = (rawPath: string | null | undefined): void => {
      if (!rawPath || isDataImageUri(rawPath) || seenPaths.has(rawPath)) {
        return;
      }
      seenPaths.add(rawPath);
      uniquePaths.push(rawPath);
    };

    for (const person of bundle.people) {
      if (eligiblePersonIds.has(person.id) && person.portrait_url) {
        enqueuePath(person.portrait_url);
      }
    }
    for (const item of bundle.media ?? []) {
      const linkedPersonIds = getMediaPersonIds(item);
      if (!allowLivingMedia) {
        if (item.event_id && livingEventIds.has(item.event_id)) {
          continue;
        }
        if (linkedPersonIds.some((pid) => livingPersonIds.has(pid))) {
          continue;
        }
      }
      if (linkedPersonIds.length > 0 && !linkedPersonIds.some((pid) => eligiblePersonIds.has(pid))) {
        continue;
      }
      enqueuePath(item.file);
    }

    let completedCount = 0;
    let totalHydratedBytes = 0;
    const totalCount = uniquePaths.length;
    if (totalCount > 0) {
      onProgress?.(0, totalCount);
    }

    await runWithConcurrency(uniquePaths, MEDIA_PROBE_CONCURRENCY, async (rawPath) => {
      if (totalHydratedBytes < maxTotalBytes) {
        const candidates = resolveMediaStoreCandidates(rawPath, origin);
        for (const key of candidates) {
          if (!isValidBookMediaStoreKey(key)) {
            continue;
          }
          const remainingBudget = maxTotalBytes - totalHydratedBytes;
          if (remainingBudget <= 0) {
            break;
          }
          const effectiveLimit = Math.min(maxImageBytes, remainingBudget);
          try {
            const obj = await ports.mediaStore.get(key);
            if (!obj) {
              continue;
            }
            const rawMime =
              (obj.contentType || inferImageMimeFromPath(key) || '').split(';')[0]?.trim().toLowerCase() ??
              '';
            const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
            if (!mime.startsWith('image/') || mime === 'image/svg+xml') {
              await obj.body.cancel().catch(() => undefined);
              continue;
            }
            if (
              typeof obj.sizeBytes === 'number' &&
              Number.isFinite(obj.sizeBytes) &&
              (obj.sizeBytes <= 0 || obj.sizeBytes > effectiveLimit)
            ) {
              await obj.body.cancel().catch(() => undefined);
              continue;
            }
            const bytes = await readStreamUpToLimit(obj.body, effectiveLimit);
            if (!bytes || bytes.byteLength === 0 || !matchesMagicBytesForMime(mime, bytes)) {
              continue;
            }
            if (totalHydratedBytes + bytes.byteLength > maxTotalBytes) {
              continue;
            }
            totalHydratedBytes += bytes.byteLength;
            const asset: EpubResolvedMediaAsset = { bytes, mediaType: mime };
            assetsByPath.set(rawPath, asset);
            assetsByPath.set(key, asset);
            const dims = parseImageBytesDimensions(bytes);
            if (dims) {
              const entry = { widthPx: dims.width, heightPx: dims.height };
              imageDimensionsByFile[rawPath] = entry;
              const baseName = key.split('/').pop();
              if (baseName) {
                imageDimensionsByFile[baseName] = entry;
              }
            }
            break;
          } catch {
            // Try next candidate key.
          }
        }
      }
      completedCount += 1;
      if (completedCount === totalCount || completedCount % 6 === 0) {
        onProgress?.(completedCount, totalCount);
      }
    });

    const resolveMediaAsset = (mediaFile: string): EpubResolvedMediaAsset | null => {
      const direct = assetsByPath.get(mediaFile);
      if (direct) {
        return direct;
      }
      const trimmed = mediaFile.trim();
      if (trimmed !== mediaFile) {
        const trimmedHit = assetsByPath.get(trimmed);
        if (trimmedHit) {
          return trimmedHit;
        }
      }
      const stripped = trimmed.replace(/^\/+/, '');
      return assetsByPath.get(stripped) ?? assetsByPath.get(`media/${stripped}`) ?? null;
    };

    return {
      resolveMediaAsset,
      imageDimensionsByFile,
      hydratedCount: assetsByPath.size > 0 ? uniquePaths.filter((p) => assetsByPath.has(p)).length : 0,
      hydratedBytes: totalHydratedBytes,
    };
  }

  const MEDIA_HEAD_CONCURRENCY = 12;

  async function probeArchiveMediaBytes(params: {
    readonly bundle: ArchiveBundle;
    readonly ports: KinloomServerPorts;
    readonly origin: string;
  }): Promise<Readonly<Record<string, number>>> {
    const { bundle, ports, origin } = params;
    const out: Record<string, number> = {};
    if (!ports.mediaStore || typeof ports.mediaStore.head !== 'function') {
      return out;
    }
    const uniquePaths: string[] = [];
    const seenPaths = new Set<string>();
    const enqueue = (rawPath: string | null | undefined): void => {
      if (!rawPath || rawPath.startsWith('data:') || seenPaths.has(rawPath)) {
        return;
      }
      seenPaths.add(rawPath);
      uniquePaths.push(rawPath);
    };
    for (const person of bundle.people) {
      if (!person.is_living && person.portrait_url) {
        enqueue(person.portrait_url);
      }
    }
    for (const item of bundle.media ?? []) {
      enqueue(item.file);
    }
    await runWithConcurrency(uniquePaths, MEDIA_HEAD_CONCURRENCY, async (rawPath) => {
      const candidates = resolveMediaStoreCandidates(rawPath, origin);
      for (const key of candidates) {
        try {
          const head = await ports.mediaStore.head(key);
          if (head.exists && typeof head.sizeBytes === 'number' && Number.isFinite(head.sizeBytes)) {
            out[rawPath] = head.sizeBytes;
            break;
          }
        } catch {
          // Fall back to next candidate key or unprobed estimate.
        }
      }
    });
    return out;
  }

  async function loadArchiveBundleForBook(
    ports: KinloomServerPorts,
    siteConfig: Parameters<typeof compileArchive>[0]['siteConfig']
  ) {
    const snapshot = await ports.repository.loadActiveSnapshot();
    const collections = extractCollectionsFromSnapshot(snapshot);
    const nowIso = ports.clock.nowIso();
    // Compile in 'private' mode here so runBookPrivacyGate() has full visibility into living names
    // to scrub prose, strip portraits, and report accurate excludedLivingPeopleCount!
    const compiled = compileArchive({
      people: collections.people,
      events: collections.events,
      places: collections.places,
      sources: collections.sources,
      kinship: collections.kinship,
      media: collections.media,
      narratives: collections.narratives,
      siteConfig,
      mode: 'private',
      generatedAt: nowIso,
      referenceYear: siteConfig.privacy.referenceYear ?? ports.clock.currentYear(),
      maxRevisionId: snapshot.head_revision_id,
    });
    return compiled.bundle;
  }

  async function loadArchiveBundleFastForStatus(
    ports: KinloomServerPorts,
    siteConfig: Parameters<typeof compileArchive>[0]['siteConfig']
  ): Promise<ArchiveBundle> {
    if (ports.bundleCache && typeof ports.bundleCache.getCached === 'function') {
      try {
        const cached = await ports.bundleCache.getCached(null);
        if (cached.status === 'hit') {
          const rawBody = cached.object.body;
          const parsed =
            cached.object.parsedBundle ??
            (typeof rawBody === 'string'
              ? (JSON.parse(rawBody) as ArchiveBundle)
              : ((await new Response(rawBody as ReadableStream<Uint8Array>).json()) as ArchiveBundle));
          if (parsed?.meta?.build_mode === 'private' && Array.isArray(parsed.people)) {
            return parsed;
          }
        }
      } catch {
        // Fall back to fresh snapshot compile when bundleCache is unavailable.
      }
    }
    return loadArchiveBundleForBook(ports, siteConfig);
  }

  /**
   * Applies the mandatory public book privacy gate (`edition: 'public'`, `includeLiving: false`,
   * `allowLivingPortraits: false`) to a raw archive bundle once and returns both the gate summary
   * and a redacted `ArchiveBundle` suitable for `planArchivalBookVolumes` so cutoff-living people
   * never appear in volume plans, segment names, or page estimates.
   */
  function buildPublicRedactedArchiveForReadiness(params: {
    readonly bundle: ArchiveBundle;
    readonly siteConfig: KinloomServerPluginContext['siteConfig'];
    readonly referenceYear: number;
  }) {
    const redacted = runBookPrivacyGate({
      bundle: params.bundle,
      siteConfig: params.siteConfig,
      edition: 'public',
      includeLiving: false,
      allowLivingPortraits: false,
      acknowledgeReviewFlags: true,
      referenceYear: params.referenceYear,
    });
    const redactedBundle: ArchiveBundle = {
      ...params.bundle,
      people: [...redacted.people],
      events: [...redacted.events],
      residence_spans: [...redacted.residenceSpans],
      places: [...redacted.places],
      kinship: [...redacted.kinship],
      sources: [...redacted.sources],
      media: [...redacted.media],
      narratives: [...redacted.narratives],
    };
    return { redacted, redactedBundle };
  }

  /**
   * Computes public member readiness counts from a pre-redacted public gate result and
   * its matching volume plan.
   */
  function computeFastPublicReadinessCounts(params: {
    readonly redacted: ReturnType<typeof runBookPrivacyGate>;
    readonly completeVolumePlan: BookVolumePlan;
  }) {
    const { redacted, completeVolumePlan } = params;
    const rawEstimatedPages = completeVolumePlan.totalEstimatedPages;
    const estimatedPages =
      redacted.people.length > 0 &&
      !completeVolumePlan.isMultiVolume &&
      rawEstimatedPages <= MAX_HARDCOVER_PAGES
        ? normalizeBookPageCount(Math.max(1, rawEstimatedPages)).finalPages
        : rawEstimatedPages;
    return {
      included_people: redacted.people.length,
      excluded_living_people: redacted.excludedLivingPeopleCount,
      included_media: redacted.media.length,
      excluded_living_media: redacted.excludedLivingMediaCount,
      estimated_pages: estimatedPages,
    };
  }

  /**
   * Lightweight admin readiness estimator accepting a raw (unfiltered) ArchiveBundle.
   * Runs `runBookPrivacyGate` (`edition: 'public'`, `includeLiving: false`,
   * `allowLivingPortraits: false`), `planArchivalBookVolumes`, and
   * `computeCoverDimensionsOffline` without HTML/SVG typesetting.
   * Returns `null` when estimated pages exceed `MAX_HARDCOVER_PAGES` (800).
   */
  function computeLightweightAdminReadiness(params: {
    readonly bundle: ArchiveBundle;
    readonly siteConfig: KinloomServerPluginContext['siteConfig'];
    readonly config: BookPublishingRuntimeConfig;
    readonly referenceYear: number;
  }): {
    readonly included_people: number;
    readonly excluded_living_people: number;
    readonly included_media: number;
    readonly excluded_living_media: number;
    readonly estimated_pages: number;
    readonly spine_width_in: number;
    readonly allow_spine_text: boolean;
    readonly provider_sku: string;
    readonly review_flags_detected: number;
  } | null {
    const { redacted, redactedBundle } = buildPublicRedactedArchiveForReadiness({
      bundle: params.bundle,
      siteConfig: params.siteConfig,
      referenceYear: params.referenceYear,
    });
    const volumePlan = planArchivalBookVolumes({
      bundle: redactedBundle,
      siteConfig: params.siteConfig,
      options: {
        trimPreset: params.config.defaultTrimPreset,
        binding: params.config.defaultBinding,
        paperStock: params.config.defaultPaperStock,
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
      },
    });
    if (volumePlan.totalEstimatedPages > MAX_HARDCOVER_PAGES) {
      return null;
    }
    const pageCountNorm = normalizeBookPageCount(Math.max(1, volumePlan.totalEstimatedPages));
    const coverDimensions = computeCoverDimensionsOffline({
      trimPreset: params.config.defaultTrimPreset,
      binding: params.config.defaultBinding,
      paperStock: params.config.defaultPaperStock,
      interiorPageCount: pageCountNorm.finalPages,
    });
    return {
      included_people: redacted.people.length,
      excluded_living_people: redacted.excludedLivingPeopleCount,
      included_media: redacted.media.length,
      excluded_living_media: redacted.excludedLivingMediaCount,
      estimated_pages: pageCountNorm.finalPages,
      spine_width_in: coverDimensions.spineWidthIn,
      allow_spine_text: coverDimensions.allowSpineText,
      provider_sku: coverDimensions.providerSku,
      review_flags_detected: redacted.reviewFlags.length,
    };
  }

  function mapPrivacyError(err: unknown): never {
    if (err instanceof BookPrivacyError) {
      throw new KinloomHttpError(422, err.code, err.message, {
        review_flags: err.reviewFlags,
      });
    }
    if (err instanceof RangeError) {
      throw new KinloomHttpError(422, 'BOOK_PREPRESS_ERROR', err.message);
    }
    throw err;
  }

  const fallbackStateStore = new InMemoryBookPublishingStateStore();
  function resolveStateStore(ctx: Pick<KinloomServerPluginContext, 'pluginDb'>): BookPublishingStateStore {
    return ctx.pluginDb
      ? new SqlBookPublishingStateStore(ctx.pluginDb, fallbackStateStore)
      : fallbackStateStore;
  }

  const defaultStaticFallbackBackend: BookPublishingBackend = {
    id: 'kinloom-book-backend-static-fallback',
    kind: 'static',
    displayName: 'Static Pipeline (Built-In Fallback)',
    version: KINLOOM_SERVER_VERSION,
    capabilities: {
      supportsLiveHealth: false,
      supportsSchedule: false,
      supportsManualTrigger: false,
      supportsDeploymentSync: false,
    },
    checkForChanges: async (bCtx) => evaluateBookBackendChangeCheck(bCtx),
    triggerBuild: async (bCtx) => ({
      accepted: false,
      status: 'skipped_unchanged',
      runId: null,
      runUrl: null,
      triggeredAt: bCtx.nowIso,
      message:
        'Static sites render books during the static publish pipeline. Configure GitHub Actions or Cloudflare Container for live triggers.',
    }),
    getSchedule: async () => ({
      supported: false,
      enabled: false,
      cron: null,
      timezone: 'UTC',
      description: 'Rendered during static site publish pipeline.',
      lastRunAt: null,
      nextRunAt: null,
      source: 'static_pipeline',
    }),
    updateSchedule: async () => {
      throw new Error('Static pipeline does not support live schedule updates.');
    },
    getHealth: async (bCtx) => ({
      backendId: 'kinloom-book-backend-static-fallback',
      backendKind: 'static',
      status: 'static_pipeline',
      monitored: false,
      summary: 'Static site pipeline — no external live publisher daemon to monitor.',
      checkedAt: bCtx.nowIso,
      contentHashDrift:
        bCtx.publishedContentHash === null || bCtx.publishedContentHash !== bCtx.currentContentHash,
      pluginVersionDrift: false,
      deployedPluginVersion: bCtx.syncedPluginVersion ?? bCtx.pluginVersion,
      expectedPluginVersion: bCtx.pluginVersion,
      currentContentHash: bCtx.currentContentHash,
      publishedContentHash: bCtx.publishedContentHash,
      lastBuildAt: bCtx.lastBuildAt,
      lastBuildStatus: bCtx.lastBuildStatus,
      checks: [],
    }),
    inspectSetup: async (bCtx) => ({
      backendId: 'kinloom-book-backend-static-fallback',
      backendKind: 'static',
      ready: true,
      summary:
        'Static pipeline fallback is active. Register @kinloom/book-backend-github-actions or @kinloom/book-backend-cloudflare-container for automated scheduled builds.',
      checkedAt: bCtx.nowIso,
      checks: [
        {
          id: 'static-pipeline',
          label: 'Static build pipeline',
          status: 'pass',
          detail: 'Books are compiled via the unified Single-IR Typst engine during static publish.',
        },
      ],
    }),
    syncDeployment: async (bCtx, req) => ({
      updated: false,
      targetVersion: req.targetVersion,
      previousVersion: bCtx.syncedPluginVersion,
      targetResource: 'static_pipeline',
      summary: 'Static pipeline requires no external workflow or container deployment sync.',
      syncedAt: bCtx.nowIso,
    }),
  };

  async function resolveCiPublishTokenFromPorts(ports: KinloomServerPorts): Promise<string | null> {
    if (options.ciPublishToken?.trim()) {
      return options.ciPublishToken.trim();
    }
    if (ports.pluginSettingsStore && typeof ports.pluginSettingsStore.getSecretValue === 'function') {
      try {
        const stored = await ports.pluginSettingsStore.getSecretValue(
          BOOK_PUBLISHING_PLUGIN_ID,
          'book_ci_publish_token'
        );
        if (stored?.trim()) return stored.trim();
      } catch {
        // Ignore secret store errors.
      }
    }
    return null;
  }

  async function resolveBookBackendFromPorts(ports: KinloomServerPorts): Promise<BookPublishingBackend> {
    if (options.bookBackend) {
      return options.bookBackend;
    }
    if (options.bookBackendFactory) {
      let settings: Readonly<Record<string, PluginSettingScalarValue>> = {};
      const secrets: Record<string, string | null> = {};
      if (ports.pluginSettingsStore) {
        try {
          const stored = await ports.pluginSettingsStore.getSettings(BOOK_PUBLISHING_PLUGIN_ID);
          if (stored) settings = stored.values;
          if (typeof ports.pluginSettingsStore.getSecretValue === 'function') {
            for (const key of ['book_ci_publish_token', 'github_token', 'container_auth_token'] as const) {
              secrets[key] = await ports.pluginSettingsStore.getSecretValue(BOOK_PUBLISHING_PLUGIN_ID, key);
            }
          }
        } catch {
          // Use empty settings fallback.
        }
      }
      const created = options.bookBackendFactory({ settings, secrets, fetchImpl: options.fetchImpl });
      if (created) return created;
    }
    return defaultStaticFallbackBackend;
  }

  const controlPlaneRoutes = createBookBackendControlPlaneRoutes({
    pluginVersion: KINLOOM_SERVER_VERSION,
    loadArchiveBundle: (ctx) => loadArchiveBundleForBook(ctx.ports as KinloomServerPorts, ctx.siteConfig),
    resolveBackend: (ctx) => resolveBookBackendFromPorts(ctx.ports as KinloomServerPorts),
    resolveStateStore: (ctx) => resolveStateStore(ctx),
    resolveCiPublishToken: (ctx) => resolveCiPublishTokenFromPorts(ctx.ports as KinloomServerPorts),
  });

  return {
    id: BOOK_PUBLISHING_PLUGIN_ID,
    name: 'Archival Book Publishing',
    documentation: BOOK_PUBLISHING_SERVER_DOCS,
    version: KINLOOM_SERVER_VERSION,
    status: 'active',
    databaseNamespace: BOOK_PUBLISHING_DATABASE_NAMESPACE,
    migrations: BOOK_PUBLISHING_PLUGIN_MIGRATIONS,
    settingsSchema,

    getStatus: async (ctx?: KinloomServerPluginStatusContext) => {
      let effective = runtimeConfig;
      let browserToken: string | null = null;
      if (ctx?.ports.pluginSettingsStore) {
        try {
          const stored = await ctx.ports.pluginSettingsStore.getSettings(BOOK_PUBLISHING_PLUGIN_ID);
          if (stored) {
            effective = applySettingsValuesToConfig(stored.values, initialConfig);
            runtimeConfig = effective;
          }
          if (typeof ctx.ports.pluginSettingsStore.getSecretValue === 'function') {
            browserToken = await ctx.ports.pluginSettingsStore.getSecretValue(
              BOOK_PUBLISHING_PLUGIN_ID,
              'cloudflare_browser_api_token'
            );
          }
        } catch {
          // Keep in-memory fallback when settings store is unavailable.
        }
      }
      const activeRenderer = resolvePdfRenderer({
        config: effective,
        secrets: { cloudflareBrowserApiToken: browserToken },
        browserBinding: (ctx?.ports as KinloomServerPorts | undefined)?.browserBinding,
      });
      return {
        status: 'active',
        detail: `publisher=${resolveActivePublisherLabel(effective)}, renderer=${activeRenderer?.adapterKind ?? 'unconfigured'}`,
      };
    },

    getReadonlySettings: (
      ctx: KinloomServerPluginReadonlySettingsContext
    ): Readonly<Record<string, PluginSettingScalarValue>> => {
      const effective = applySettingsValuesToConfig(ctx.values, initialConfig);
      const configured: string[] = [];
      for (const key of [
        'lulu_client_id',
        'lulu_client_secret',
        'lulu_webhook_secret',
        'cloudflare_browser_api_token',
      ] as const) {
        if (ctx.configuredSecrets[key]) {
          configured.push(key);
        }
      }
      const browserBinding =
        options.browserBinding ?? (ctx.ports as KinloomServerPorts | undefined)?.browserBinding;
      const resolvedRendererKind =
        options.pdfRenderer?.adapterKind ??
        (isCloudflareBrowserQuickActionBinding(browserBinding)
          ? 'cloudflare-browser-binding'
          : effective.cloudflareAccountId.trim() && ctx.configuredSecrets['cloudflare_browser_api_token']
            ? 'cloudflare-browser-rendering'
            : 'unconfigured');
      if (resolvedRendererKind === 'cloudflare-browser-binding') {
        configured.push('env.BROWSER (native Worker binding)');
      }
      return {
        active_publisher: resolveActivePublisherLabel(effective),
        pdf_renderer: resolvedRendererKind,
        configured_credentials: configured.length > 0 ? configured.join(', ') : 'none stored',
      };
    },

    onSettingsUpdated: (event) => {
      runtimeConfig = applySettingsValuesToConfig(event.values, initialConfig);
    },

    onPluginVersionUpdated: async (event: KinloomServerPluginVersionUpdatedEvent) => {
      const serverPorts = event.ports as KinloomServerPorts;
      const backend = await resolveBookBackendFromPorts(serverPorts);
      if (!backend.capabilities.supportsDeploymentSync) {
        return;
      }
      const nowIso = serverPorts.clock.nowIso();
      const stateStore = event.pluginDb
        ? new SqlBookPublishingStateStore(event.pluginDb, fallbackStateStore)
        : fallbackStateStore;
      const referenceYear = event.siteConfig.privacy.referenceYear ?? serverPorts.clock.currentYear();
      const { currentContentHash, state: existing } = await resolveCachedBookContentHash({
        repository: serverPorts.repository,
        stateStore,
        loadArchiveBundle: () => loadArchiveBundleForBook(serverPorts, event.siteConfig),
        edition: event.mode === 'private' ? 'private' : 'public',
        siteConfig: event.siteConfig,
        referenceYear,
        nowIso,
      });
      const result = await backend.syncDeployment(
        {
          siteOrigin: event.siteOrigin ?? '',
          currentContentHash,
          publishedContentHash: existing?.publishedContentHash ?? null,
          engineVersion: BOOK_TYPST_ENGINE_VERSION,
          publishedEngineVersion: existing?.publishedEngineVersion ?? null,
          pluginVersion: event.targetVersion,
          syncedPluginVersion: existing?.syncedPluginVersion ?? null,
          lastBuildAt: existing?.lastBuildAt ?? null,
          lastBuildStatus: existing?.lastBuildStatus ?? 'idle',
          nowIso,
        },
        {
          targetVersion: event.targetVersion,
          preserveSchedule: true,
          dryRun: false,
        }
      );
      await stateStore.saveState({
        syncedPluginVersion: result.targetVersion,
        updatedAt: nowIso,
      });
    },

    routes: [
      ...controlPlaneRoutes,
      {
        method: 'GET',
        pathPrefix: BOOK_PUBLISHING_STATUS_ROUTE,
        minRole: 'admin',
        async handle(ctx): Promise<Response> {
          if (ctx.url.pathname.replace(/\/+$/, '') !== BOOK_PUBLISHING_STATUS_ROUTE) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
          }
          const serverPorts = ctx.ports as KinloomServerPorts;
          const { config, secrets } = await loadEffectiveConfigAndSecrets(serverPorts);
          const bundle = await loadArchiveBundleForBook(serverPorts, ctx.siteConfig);
          const nowIso = serverPorts.clock.nowIso();

          const jobsStore = resolveJobsStore(ctx);
          const jobs = await jobsStore.listJobs();
          const activePdfRenderer = resolvePdfRenderer({
            config,
            secrets,
            browserBinding: serverPorts.browserBinding,
          });
          const rendererKind = activePdfRenderer?.adapterKind ?? 'unconfigured';
          const nowMs = Date.parse(nowIso) || Date.now();

          const latestCached = await loadCachedRenderManifest(serverPorts, BOOK_RENDER_CACHE_LATEST_KEY);
          const effectiveSpec = latestCached ? latestCached.spec : normalizeBookRenderSpec({}, config);
          const currentContentHash = await computeBookContentHash({
            bundle,
            siteConfig: ctx.siteConfig,
            spec: effectiveSpec,
            rendererKind,
          });
          const contentChanged = !latestCached || latestCached.contentHash !== currentContentHash;

          const latestCachedMatchesDefaultPublicSpec =
            latestCached !== null &&
            !contentChanged &&
            latestCached.spec.edition === 'public' &&
            !latestCached.spec.includeLiving &&
            !latestCached.spec.allowLivingPortraits &&
            !latestCached.spec.branchId &&
            !latestCached.spec.rootPersonId &&
            latestCached.spec.volumeNumber === undefined &&
            latestCached.spec.trimPreset === config.defaultTrimPreset &&
            latestCached.spec.binding === config.defaultBinding &&
            latestCached.spec.paperStock === config.defaultPaperStock;

          const readinessPayload = latestCachedMatchesDefaultPublicSpec
            ? {
                included_people: latestCached.report.counts.includedPeople,
                excluded_living_people: latestCached.report.counts.excludedLivingPeople,
                included_media: latestCached.report.counts.includedMedia,
                excluded_living_media: latestCached.report.counts.excludedLivingMedia,
                estimated_pages: latestCached.report.counts.finalPageCount,
                spine_width_in: latestCached.report.coverDimensions.spineWidthIn,
                allow_spine_text: latestCached.report.coverDimensions.allowSpineText,
                provider_sku: latestCached.report.coverDimensions.providerSku,
                review_flags_detected: latestCached.report.privacy.reviewFlagsDetected,
              }
            : computeLightweightAdminReadiness({
                bundle,
                siteConfig: ctx.siteConfig,
                config,
                referenceYear: parseReferenceYear(nowIso),
              });

          let cachedRenderPayload: Record<string, unknown> | null = null;
          if (latestCached) {
            const [interiorToken, coverToken] = await Promise.all([
              signExistingArtifactToken({
                ctx,
                artifactId: latestCached.interiorArtifactId,
                fileName: 'kinloom-book-interior.pdf',
                nowMs,
              }),
              signExistingArtifactToken({
                ctx,
                artifactId: latestCached.coverArtifactId,
                fileName: 'kinloom-book-cover.pdf',
                nowMs,
              }),
            ]);
            cachedRenderPayload = {
              content_hash: latestCached.contentHash,
              compiled_at: latestCached.compiledAt,
              renderer: latestCached.renderer,
              up_to_date: !contentChanged,
              spec: latestCached.spec,
              report: latestCached.report,
              artifacts: {
                interior_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${interiorToken.token}`,
                cover_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${coverToken.token}`,
                interior_bytes: latestCached.interiorBytes,
                cover_bytes: latestCached.coverBytes,
                expires_at: interiorToken.expiresAtIso,
              },
            };
          }

          return jsonResponse(
            {
              plugin_id: BOOK_PUBLISHING_PLUGIN_ID,
              active_publisher: resolveActivePublisherLabel(config),
              publisher_provider: config.publisherProvider,
              environment: config.environment,
              pdf_renderer: rendererKind,
              lulu_credentials_configured: Boolean(secrets.luluClientId && secrets.luluClientSecret),
              defaults: {
                trim_preset: config.defaultTrimPreset,
                binding: config.defaultBinding,
                paper_stock: config.defaultPaperStock,
                shipping_level: config.defaultShippingLevel,
                contact_email: config.contactEmail,
              },
              branches: ctx.siteConfig.branches.map((b) => ({ id: b.id, label: b.label })),
              readiness: readinessPayload,
              current_content_hash: currentContentHash,
              content_changed: contentChanged,
              cached_render: cachedRenderPayload,
              jobs,
            },
            200,
            { 'cache-control': 'no-store' }
          );
        },
      },
      {
        method: 'POST',
        pathPrefix: BOOK_PUBLISHING_COMPILE_ROUTE,
        minRole: 'admin',
        async handle(ctx): Promise<Response> {
          if (ctx.url.pathname.replace(/\/+$/, '') !== BOOK_PUBLISHING_COMPILE_ROUTE) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route POST ${ctx.url.pathname} was not found.`);
          }
          let rawBody: unknown;
          try {
            rawBody = await ctx.request.json();
          } catch {
            throw new KinloomHttpError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
          }
          const parsed = CompileBookRequestSchema.safeParse(rawBody);
          if (!parsed.success) {
            throw new KinloomHttpError(
              422,
              'VALIDATION_ERROR',
              parsed.error.issues[0]?.message ?? 'Invalid book compile request.'
            );
          }

          const serverPorts = ctx.ports as KinloomServerPorts;
          const { config, secrets } = await loadEffectiveConfigAndSecrets(serverPorts);
          const rawBundle = await loadArchiveBundleForBook(serverPorts, ctx.siteConfig);
          const nowIso = serverPorts.clock.nowIso();
          const nowMs = Date.parse(nowIso) || Date.now();
          const normalizedSpec = normalizeBookRenderSpec(parsed.data, config);
          const activePdfRenderer = requirePdfRenderer({
            config,
            secrets,
            browserBinding: serverPorts.browserBinding,
          });
          const contentHash = await computeBookContentHash({
            bundle: rawBundle,
            siteConfig: ctx.siteConfig,
            spec: normalizedSpec,
            rendererKind: activePdfRenderer.adapterKind,
          });

          // Enforce privacy before serving any cached render
          const privateBlocked = normalizedSpec.edition === 'private' && parsed.data.includeLiving !== true;
          if (!privateBlocked) {
            const cached = await loadCachedRenderManifest(serverPorts, cacheManifestKey(contentHash));
            const needsReviewAck =
              cached &&
              normalizedSpec.edition === 'public' &&
              cached.report.privacy.reviewFlagsDetected > 0 &&
              parsed.data.acknowledgeReviewFlags !== true;
            if (cached && !needsReviewAck) {
              const [interiorArtifact, coverArtifact] = await Promise.all([
                signExistingArtifactToken({
                  ctx,
                  artifactId: cached.interiorArtifactId,
                  fileName: 'kinloom-book-interior.pdf',
                  nowMs,
                }),
                signExistingArtifactToken({
                  ctx,
                  artifactId: cached.coverArtifactId,
                  fileName: 'kinloom-book-cover.pdf',
                  nowMs,
                }),
              ]);
              // Keep latest pointer aligned with the most recently requested cached spec
              await saveCachedRenderManifest(serverPorts, cached);

              let inlineBase64:
                | { readonly interior_pdf_base64: string; readonly cover_pdf_base64: string }
                | undefined;
              if (parsed.data.includeInlineBase64) {
                const [intObj, covObj] = await Promise.all([
                  serverPorts.mediaStore.get(artifactMediaKey(cached.interiorArtifactId)),
                  serverPorts.mediaStore.get(artifactMediaKey(cached.coverArtifactId)),
                ]);
                if (intObj && covObj) {
                  const [intBuf, covBuf] = await Promise.all([
                    new Response(intObj.body).arrayBuffer(),
                    new Response(covObj.body).arrayBuffer(),
                  ]);
                  inlineBase64 = {
                    interior_pdf_base64: base64UrlEncodeBytes(new Uint8Array(intBuf)),
                    cover_pdf_base64: base64UrlEncodeBytes(new Uint8Array(covBuf)),
                  };
                }
              }

              return jsonResponse(
                {
                  cached: true,
                  content_hash: contentHash,
                  compiled_at: cached.compiledAt,
                  spec: cached.spec,
                  report: cached.report,
                  renderer: cached.renderer,
                  artifacts: {
                    interior_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${interiorArtifact.token}`,
                    cover_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${coverArtifact.token}`,
                    interior_bytes: cached.interiorBytes,
                    cover_bytes: cached.coverBytes,
                    expires_at: interiorArtifact.expiresAtIso,
                    ...(inlineBase64 ?? {}),
                  },
                },
                200,
                { 'cache-control': 'no-store' }
              );
            }
          }

          const { bundle, imageDimensionsByFile } = await prepareBookMediaForServerRender({
            bundle: rawBundle,
            ctx,
            ports: serverPorts,
            nowMs,
            includeLiving: parsed.data.includeLiving,
            allowLivingPortraits: parsed.data.allowLivingPortraits,
            branchId: parsed.data.branchId,
          });

          let compiled: ReturnType<typeof compileArchivalBook>;
          try {
            compiled = compileArchivalBook({
              bundle,
              siteConfig: ctx.siteConfig,
              options: {
                title: parsed.data.title,
                subtitle: parsed.data.subtitle,
                dedication: parsed.data.dedication,
                trimPreset: normalizedSpec.trimPreset,
                binding: normalizedSpec.binding,
                paperStock: normalizedSpec.paperStock,
                edition: normalizedSpec.edition,
                includeLiving: parsed.data.includeLiving,
                allowLivingPortraits: parsed.data.allowLivingPortraits,
                acknowledgeReviewFlags: parsed.data.acknowledgeReviewFlags,
                branchId: parsed.data.branchId,
                rootPersonId: parsed.data.rootPersonId,
                proofMarks: parsed.data.proofMarks,
                mediaBaseUrl: ctx.url.origin,
                imageDimensionsByFile,
                generatedAtIso: nowIso,
                referenceYear: parseReferenceYear(nowIso),
              },
            });
          } catch (err) {
            mapPrivacyError(err);
          }

          const { interiorArtifactId, coverArtifactId } = cachedArtifactIdsForHash(contentHash);
          let interiorPdf: Uint8Array;
          let interiorArtifact: {
            readonly artifactId: string;
            readonly token: string;
            readonly expiresAtIso: string;
          };
          try {
            interiorPdf = await activePdfRenderer.renderInterior(compiled);
            interiorArtifact = await storeSignedArtifact({
              ctx,
              ports: serverPorts,
              bytes: interiorPdf,
              fileName: 'kinloom-book-interior.pdf',
              nowMs,
              artifactId: interiorArtifactId,
            });
          } catch (err) {
            throw wrapBookRenderError(
              'rendering the book interior PDF',
              err,
              compiled.report.counts.finalPageCount
            );
          }
          let coverPdf: Uint8Array;
          let coverArtifact: {
            readonly artifactId: string;
            readonly token: string;
            readonly expiresAtIso: string;
          };
          try {
            coverPdf = await activePdfRenderer.renderCover(compiled, compiled.report.coverDimensions);
            coverArtifact = await storeSignedArtifact({
              ctx,
              ports: serverPorts,
              bytes: coverPdf,
              fileName: 'kinloom-book-cover.pdf',
              nowMs,
              artifactId: coverArtifactId,
            });
          } catch (err) {
            throw wrapBookRenderError(
              'rendering the book cover PDF',
              err,
              compiled.report.counts.finalPageCount
            );
          }
          const interiorBytesLen = interiorPdf.byteLength;
          const coverBytesLen = coverPdf.byteLength;

          const adminFormat = inferDownloadFormatFromTrimPreset(normalizedSpec.trimPreset);
          const memberPdfManifest: CachedBookRenderManifest = {
            version: 1,
            contentHash,
            compiledAt: nowIso,
            renderer: activePdfRenderer.adapterKind,
            format: adminFormat,
            spec: normalizedSpec,
            report: compiled.report,
            interiorArtifactId,
            coverArtifactId,
            interiorBytes: interiorBytesLen,
            coverBytes: coverBytesLen,
          };
          await saveCachedRenderManifest(serverPorts, memberPdfManifest);
          if (!normalizedSpec.branchId) {
            const fmtBody = new TextEncoder().encode(JSON.stringify(memberPdfManifest));
            const fmtSha = await sha256Hex(fmtBody);
            await serverPorts.mediaStore.put({
              key: memberFormatCacheKey(adminFormat),
              body: fmtBody.buffer.slice(0),
              contentType: 'application/json',
              sha256: fmtSha,
            });
          }

          return jsonResponse(
            {
              cached: false,
              content_hash: contentHash,
              compiled_at: nowIso,
              spec: normalizedSpec,
              report: compiled.report,
              renderer: activePdfRenderer.adapterKind,
              artifacts: {
                interior_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${interiorArtifact.token}`,
                cover_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${coverArtifact.token}`,
                interior_bytes: interiorBytesLen,
                cover_bytes: coverBytesLen,
                expires_at: interiorArtifact.expiresAtIso,
                ...(parsed.data.includeInlineBase64
                  ? {
                      interior_pdf_base64: base64UrlEncodeBytes(interiorPdf),
                      cover_pdf_base64: base64UrlEncodeBytes(coverPdf),
                    }
                  : {}),
              },
              preview: {
                interior_html: compiled.interiorHtml,
                cover_html: compiled.coverHtml,
              },
            },
            200,
            { 'cache-control': 'no-store' }
          );
        },
      },
      {
        method: 'GET',
        pathPrefix: BOOK_PUBLISHING_MEMBER_STATUS_ROUTE,
        minRole: 'viewer',
        async handle(ctx): Promise<Response> {
          if (ctx.url.pathname.replace(/\/+$/, '') !== BOOK_PUBLISHING_MEMBER_STATUS_ROUTE) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
          }
          const serverPorts = ctx.ports as KinloomServerPorts;
          const { config, secrets } = await loadEffectiveConfigAndSecrets(serverPorts);
          const activePdfRenderer = resolvePdfRenderer({
            config,
            secrets,
            browserBinding: serverPorts.browserBinding,
          });
          const rendererKind = activePdfRenderer?.adapterKind ?? 'unconfigured';
          const pdfAvailable = rendererKind !== 'unconfigured';
          const branchesPayload = ctx.siteConfig.branches.map((b) => ({ id: b.id, label: b.label }));
          const isLite = ctx.url.searchParams.get('lite') === '1';

          if (isLite && !pdfAvailable) {
            return jsonResponse(
              {
                plugin_id: BOOK_PUBLISHING_PLUGIN_ID,
                pdf_available: false,
                epub_available: true,
                branches: branchesPayload,
                readiness: null,
                content_changed: false,
                cached_render: null,
              },
              200,
              { 'cache-control': 'no-store' }
            );
          }

          const bundle = await loadArchiveBundleFastForStatus(serverPorts, ctx.siteConfig);
          const nowIso = serverPorts.clock.nowIso();
          const { redacted: publicRedacted, redactedBundle: publicRedactedBundle } =
            buildPublicRedactedArchiveForReadiness({
              bundle,
              siteConfig: ctx.siteConfig,
              referenceYear: parseReferenceYear(nowIso),
            });

          if (isLite) {
            const defaultPlan = planArchivalBookVolumes({
              bundle: publicRedactedBundle,
              siteConfig: ctx.siteConfig,
              options: {
                trimPreset: config.defaultTrimPreset,
                binding: config.defaultBinding,
                paperStock: config.defaultPaperStock,
                edition: 'public',
                includeLiving: false,
                allowLivingPortraits: false,
              },
            });
            return jsonResponse(
              {
                plugin_id: BOOK_PUBLISHING_PLUGIN_ID,
                pdf_available: pdfAvailable,
                epub_available: true,
                branches: branchesPayload,
                readiness: computeFastPublicReadinessCounts({
                  redacted: publicRedacted,
                  completeVolumePlan: defaultPlan,
                }),
                content_changed: true,
                cached_render: null,
              },
              200,
              { 'cache-control': 'no-store' }
            );
          }

          const mediaBytesByFile = await probeArchiveMediaBytes({
            bundle: publicRedactedBundle,
            ports: serverPorts,
            origin: ctx.url.origin,
          });

          const buildPlansForTrim = (trimPreset: BookTrimPresetId) => {
            const complete = planArchivalBookVolumes({
              bundle: publicRedactedBundle,
              siteConfig: ctx.siteConfig,
              mediaBytesByFile,
              options: {
                trimPreset,
                binding: config.defaultBinding,
                paperStock: config.defaultPaperStock,
                edition: 'public',
                includeLiving: false,
                allowLivingPortraits: false,
              },
            });
            const byBranch: Record<string, Record<string, unknown>> = {
              '': serializeVolumePlan(complete),
            };
            for (const branch of ctx.siteConfig.branches) {
              const branchPlan = planArchivalBookVolumes({
                bundle: publicRedactedBundle,
                siteConfig: ctx.siteConfig,
                mediaBytesByFile,
                options: {
                  trimPreset,
                  binding: config.defaultBinding,
                  paperStock: config.defaultPaperStock,
                  edition: 'public',
                  includeLiving: false,
                  allowLivingPortraits: false,
                  branchId: branch.id,
                },
              });
              byBranch[branch.id] = serializeVolumePlan(branchPlan);
            }
            return { complete, byBranch };
          };

          const portraitPlans = buildPlansForTrim('quarto-8.5x11');
          const landscapePlans = buildPlansForTrim('us-letter-landscape');
          const defaultIsLandscape =
            inferDownloadFormatFromTrimPreset(config.defaultTrimPreset) === 'landscape-pdf';
          const completeVolumePlan = defaultIsLandscape ? landscapePlans.complete : portraitPlans.complete;
          const volumePlansByBranch = defaultIsLandscape ? landscapePlans.byBranch : portraitPlans.byBranch;
          const volumePlansByFormat: Record<string, Record<string, Record<string, unknown>>> = {
            'portrait-pdf': portraitPlans.byBranch,
            'landscape-pdf': landscapePlans.byBranch,
          };

          const nowMs = Date.parse(nowIso) || Date.now();
          const latestCached = await loadCachedRenderManifest(serverPorts, BOOK_RENDER_CACHE_LATEST_KEY);
          const isSafePublicCache =
            latestCached !== null &&
            latestCached.spec.edition === 'public' &&
            !latestCached.spec.includeLiving &&
            !latestCached.spec.allowLivingPortraits &&
            !latestCached.spec.branchId &&
            !latestCached.spec.rootPersonId &&
            latestCached.spec.volumeNumber === undefined;
          const safeCached = isSafePublicCache ? latestCached : null;
          const contentChanged =
            !safeCached ||
            safeCached.contentHash !==
              (await computeBookContentHash({
                bundle,
                siteConfig: ctx.siteConfig,
                spec: safeCached.spec,
                rendererKind,
              }));

          let cachedRenderPayload: Record<string, unknown> | null = null;
          if (safeCached && pdfAvailable) {
            const [interiorToken, coverToken] = await Promise.all([
              signExistingArtifactToken({
                ctx,
                artifactId: safeCached.interiorArtifactId,
                fileName: 'kinloom-book-interior.pdf',
                nowMs,
              }),
              signExistingArtifactToken({
                ctx,
                artifactId: safeCached.coverArtifactId,
                fileName: 'kinloom-book-cover.pdf',
                nowMs,
              }),
            ]);
            cachedRenderPayload = {
              content_hash: safeCached.contentHash,
              compiled_at: safeCached.compiledAt,
              renderer: safeCached.renderer,
              up_to_date: !contentChanged,
              spec: safeCached.spec,
              report: safeCached.report,
              artifacts: {
                interior_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${interiorToken.token}`,
                cover_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${coverToken.token}`,
                interior_bytes: safeCached.interiorBytes,
                cover_bytes: safeCached.coverBytes,
                expires_at: interiorToken.expiresAtIso,
              },
            };
          }

          const cachedRendersByFormat: Record<string, Record<string, unknown>> = {};
          if (cachedRenderPayload && safeCached) {
            const inferredFmt =
              safeCached.format ?? inferDownloadFormatFromTrimPreset(safeCached.spec.trimPreset);
            cachedRendersByFormat[inferredFmt] = cachedRenderPayload;
          }
          const formatChecks: readonly BookDownloadFormat[] = ['portrait-pdf', 'landscape-pdf', 'epub'];
          await Promise.all(
            formatChecks.map(async (fmt) => {
              if (fmt !== 'epub' && !pdfAvailable) {
                return;
              }
              const fmtCached = await loadCachedRenderManifest(serverPorts, memberFormatCacheKey(fmt));
              if (
                !fmtCached ||
                fmtCached.spec.edition !== 'public' ||
                fmtCached.spec.includeLiving ||
                fmtCached.spec.allowLivingPortraits ||
                fmtCached.spec.branchId ||
                fmtCached.spec.volumeNumber !== undefined
              ) {
                return;
              }
              const fmtHash = await computeBookContentHash({
                bundle,
                siteConfig: ctx.siteConfig,
                spec: fmtCached.spec,
                rendererKind: fmt === 'epub' ? EPUB_IR_RENDERER_KIND : rendererKind,
              });
              const upToDate = fmtCached.contentHash === fmtHash;
              if (fmt === 'epub' && fmtCached.epubArtifactId) {
                const epubTok = await signExistingArtifactToken({
                  ctx,
                  artifactId: fmtCached.epubArtifactId,
                  fileName: 'kinloom-family-book.epub',
                  nowMs,
                });
                cachedRendersByFormat['epub'] = {
                  content_hash: fmtCached.contentHash,
                  compiled_at: fmtCached.compiledAt,
                  renderer: fmtCached.renderer,
                  format: 'epub',
                  up_to_date: upToDate,
                  spec: fmtCached.spec,
                  report: fmtCached.report,
                  artifacts: {
                    interior_pdf_url: '',
                    cover_pdf_url: '',
                    interior_bytes: 0,
                    cover_bytes: 0,
                    epub_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${epubTok.token}`,
                    epub_bytes: fmtCached.epubBytes ?? 0,
                    expires_at: epubTok.expiresAtIso,
                  },
                };
              } else if (fmt !== 'epub' && fmtCached.interiorArtifactId && fmtCached.coverArtifactId) {
                const [intTok, covTok] = await Promise.all([
                  signExistingArtifactToken({
                    ctx,
                    artifactId: fmtCached.interiorArtifactId,
                    fileName: `kinloom-book-${fmt}-interior.pdf`,
                    nowMs,
                  }),
                  signExistingArtifactToken({
                    ctx,
                    artifactId: fmtCached.coverArtifactId,
                    fileName: `kinloom-book-${fmt}-cover.pdf`,
                    nowMs,
                  }),
                ]);
                cachedRendersByFormat[fmt] = {
                  content_hash: fmtCached.contentHash,
                  compiled_at: fmtCached.compiledAt,
                  renderer: fmtCached.renderer,
                  format: fmt,
                  up_to_date: upToDate,
                  spec: fmtCached.spec,
                  report: fmtCached.report,
                  artifacts: {
                    interior_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${intTok.token}`,
                    cover_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${covTok.token}`,
                    interior_bytes: fmtCached.interiorBytes,
                    cover_bytes: fmtCached.coverBytes,
                    expires_at: intTok.expiresAtIso,
                  },
                };
              }
            })
          );

          const cachedRendersByVolume: Record<string, Record<string, unknown>> = {};
          if (pdfAvailable) {
            const formatPlanPairs: readonly [BookDownloadFormat, BookVolumePlan][] = [
              ['portrait-pdf', portraitPlans.complete],
              ['landscape-pdf', landscapePlans.complete],
            ];
            await Promise.all(
              formatPlanPairs
                .filter(([, plan]) => plan.isMultiVolume)
                .flatMap(([fmt, plan]) =>
                  plan.volumes.map(async (vol) => {
                    const volCached = await loadCachedRenderManifest(
                      serverPorts,
                      memberVolumeCacheKey(fmt, '', vol.volumeNumber)
                    );
                    if (
                      !volCached ||
                      volCached.spec.edition !== 'public' ||
                      volCached.spec.includeLiving ||
                      volCached.spec.allowLivingPortraits ||
                      !volCached.interiorArtifactId ||
                      !volCached.coverArtifactId
                    ) {
                      return;
                    }
                    const volBundle = filterBundleForBookVolume(bundle, vol.personIds);
                    const volHash = await computeBookContentHash({
                      bundle: volBundle,
                      siteConfig: ctx.siteConfig,
                      spec: volCached.spec,
                      rendererKind,
                    });
                    const [intTok, covTok] = await Promise.all([
                      signExistingArtifactToken({
                        ctx,
                        artifactId: volCached.interiorArtifactId,
                        fileName: `kinloom-book-${fmt}-vol-${vol.volumeNumber}-interior.pdf`,
                        nowMs,
                      }),
                      signExistingArtifactToken({
                        ctx,
                        artifactId: volCached.coverArtifactId,
                        fileName: `kinloom-book-${fmt}-vol-${vol.volumeNumber}-cover.pdf`,
                        nowMs,
                      }),
                    ]);
                    cachedRendersByVolume[`${fmt}::::vol-${vol.volumeNumber}`] = {
                      content_hash: volCached.contentHash,
                      compiled_at: volCached.compiledAt,
                      renderer: volCached.renderer,
                      format: fmt,
                      volume_number: vol.volumeNumber,
                      total_volumes: plan.totalVolumes,
                      volume_title: vol.title,
                      up_to_date: volCached.contentHash === volHash,
                      spec: volCached.spec,
                      report: volCached.report,
                      artifacts: {
                        interior_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${intTok.token}`,
                        cover_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${covTok.token}`,
                        interior_bytes: volCached.interiorBytes,
                        cover_bytes: volCached.coverBytes,
                        expires_at: intTok.expiresAtIso,
                      },
                    };
                  })
                )
            );
          }

          const safeCachedMatchesDefaultSpec =
            safeCached !== null &&
            !contentChanged &&
            safeCached.spec.trimPreset === config.defaultTrimPreset &&
            safeCached.spec.binding === config.defaultBinding &&
            safeCached.spec.paperStock === config.defaultPaperStock;

          const readinessPayload = safeCachedMatchesDefaultSpec
            ? {
                included_people: safeCached.report.counts.includedPeople,
                excluded_living_people: safeCached.report.counts.excludedLivingPeople,
                included_media: safeCached.report.counts.includedMedia,
                excluded_living_media: safeCached.report.counts.excludedLivingMedia,
                estimated_pages: safeCached.report.counts.finalPageCount,
              }
            : computeFastPublicReadinessCounts({
                redacted: publicRedacted,
                completeVolumePlan,
              });

          return jsonResponse(
            {
              plugin_id: BOOK_PUBLISHING_PLUGIN_ID,
              pdf_available: pdfAvailable,
              epub_available: true,
              branches: branchesPayload,
              readiness: readinessPayload,
              content_changed: contentChanged,
              cached_render: cachedRenderPayload,
              cached_renders_by_format: cachedRendersByFormat,
              volume_plan: volumePlansByBranch[''],
              volume_plans_by_branch: volumePlansByBranch,
              volume_plans_by_format: volumePlansByFormat,
              cached_renders_by_volume: cachedRendersByVolume,
            },
            200,
            { 'cache-control': 'no-store' }
          );
        },
      },
      {
        method: 'POST',
        pathPrefix: BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE,
        minRole: 'viewer',
        async handle(ctx): Promise<Response> {
          if (ctx.url.pathname.replace(/\/+$/, '') !== BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route POST ${ctx.url.pathname} was not found.`);
          }
          let rawBody: unknown = {};
          try {
            const text = await ctx.request.text();
            rawBody = text.trim() ? JSON.parse(text) : {};
          } catch {
            throw new KinloomHttpError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
          }
          const parsed = MemberCompileBookRequestSchema.safeParse(rawBody);
          if (!parsed.success) {
            throw new KinloomHttpError(
              422,
              'VALIDATION_ERROR',
              parsed.error.issues[0]?.message ?? 'Invalid member book compile request.'
            );
          }

          const wantsStream = (ctx.request.headers.get('accept') ?? '')
            .toLowerCase()
            .includes('application/x-ndjson');

          const runMemberCompile = async (
            emitProgress?: (evt: MemberCompileProgressEvent) => void
          ): Promise<Record<string, unknown>> => {
            const serverPorts = ctx.ports as KinloomServerPorts;
            const { config, secrets } = await loadEffectiveConfigAndSecrets(serverPorts);
            const requestedFormat = parsed.data.format;
            emitProgress?.({
              type: 'progress',
              stage: 'checking_cache',
              percent: 5,
              message: 'Checking archive & cached editions…',
            });
            const rawBundle = await loadArchiveBundleFastForStatus(serverPorts, ctx.siteConfig);
            const nowIso = serverPorts.clock.nowIso();
            const nowMs = Date.parse(nowIso) || Date.now();

            const resolvedTrimPreset = resolveMemberTrimPresetForFormat(
              requestedFormat,
              parsed.data.trimPreset,
              config.defaultTrimPreset
            );
            const effectiveFormat: BookDownloadFormat =
              requestedFormat ?? inferDownloadFormatFromTrimPreset(resolvedTrimPreset);

            const normalizedSpec = normalizeBookRenderSpec(
              {
                title: parsed.data.title,
                branchId: parsed.data.branchId,
                trimPreset: resolvedTrimPreset,
                edition: 'public',
                includeLiving: false,
                allowLivingPortraits: false,
                proofMarks: false,
              },
              config
            );

            if (effectiveFormat === 'epub') {
              const epubContentHash = await computeBookContentHash({
                bundle: rawBundle,
                siteConfig: ctx.siteConfig,
                spec: normalizedSpec,
                rendererKind: EPUB_IR_RENDERER_KIND,
              });
              const cachedEpub = await loadCachedRenderManifest(
                serverPorts,
                cacheManifestKey(epubContentHash)
              );
              if (
                cachedEpub?.epubArtifactId &&
                cachedEpub.renderer === EPUB_IR_RENDERER_KIND &&
                cachedEpub.spec.edition === 'public' &&
                !cachedEpub.spec.includeLiving
              ) {
                const epubHead = await serverPorts.mediaStore.head(
                  artifactMediaKey(cachedEpub.epubArtifactId)
                );
                if (epubHead.exists) {
                  const epubArtifact = await signExistingArtifactToken({
                    ctx,
                    artifactId: cachedEpub.epubArtifactId,
                    fileName: 'kinloom-family-book.epub',
                    nowMs,
                  });
                  return {
                    cached: true,
                    format: 'epub',
                    content_hash: epubContentHash,
                    compiled_at: cachedEpub.compiledAt,
                    spec: cachedEpub.spec,
                    report: cachedEpub.report,
                    renderer: cachedEpub.renderer,
                    artifacts: {
                      interior_pdf_url: '',
                      cover_pdf_url: '',
                      interior_bytes: 0,
                      cover_bytes: 0,
                      epub_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${epubArtifact.token}`,
                      epub_bytes: cachedEpub.epubBytes ?? 0,
                      expires_at: epubArtifact.expiresAtIso,
                    },
                  };
                }
              }

              const epubReferenceYear = parseReferenceYear(nowIso);
              const hydratedMedia = await hydrateBookMediaForEpub({
                bundle: rawBundle,
                ctx,
                ports: serverPorts,
                includeLiving: false,
                allowLivingPortraits: false,
                branchId: normalizedSpec.branchId || undefined,
                referenceYear: epubReferenceYear,
                onProgress: (completed, total) => {
                  const pct = total > 0 ? Math.min(36, 10 + Math.round((completed / total) * 26)) : 20;
                  emitProgress?.({
                    type: 'progress',
                    stage: 'preparing_media',
                    percent: pct,
                    message: `Preparing archival photos & portraits (${completed} of ${total})…`,
                    completed,
                    total,
                  });
                },
              });

              emitProgress?.({
                type: 'progress',
                stage: 'typesetting',
                percent: 45,
                message: 'Building Kindle EPUB 3.0 chapters, charts, endnotes & index…',
              });
              let ir: BookIntermediateRepresentation;
              let epubResult: Awaited<ReturnType<typeof emitEpubFromBookIrAsync>>;
              try {
                ir = await compileBookIr({
                  bundle: rawBundle,
                  siteConfig: ctx.siteConfig,
                  options: {
                    title: normalizedSpec.title || undefined,
                    edition: 'public',
                    includeLiving: false,
                    allowLivingPortraits: false,
                    acknowledgeReviewFlags: true,
                    branchId: normalizedSpec.branchId || undefined,
                    generatedAtIso: nowIso,
                    referenceYear: epubReferenceYear,
                    imageDimensionsByFile: hydratedMedia.imageDimensionsByFile,
                  },
                });
                const coverSvg = buildShelfCoverSvg(ir);
                const coverPngBytes = serverPorts.ogImageRasterizer
                  ? await rasterizeEpubCoverWithTimeout(serverPorts.ogImageRasterizer, coverSvg)
                  : null;
                const coverImage: EpubResolvedMediaAsset = {
                  bytes:
                    coverPngBytes ??
                    (await buildFallbackEpubCoverPngAsync(EPUB_COVER_WIDTH_PX, EPUB_COVER_HEIGHT_PX)),
                  mediaType: 'image/png',
                };
                epubResult = await emitEpubFromBookIrAsync(ir, {
                  resolveMediaAsset: hydratedMedia.resolveMediaAsset,
                  coverImage,
                });
              } catch (err) {
                throw wrapBookRenderError('building the Kindle EPUB 3.0 edition', err);
              }
              const epubReport = buildEpubBuildReportFromIr({
                ir,
                spec: normalizedSpec,
                chapterCount: epubResult.chapterCount,
              });
              emitProgress?.({
                type: 'progress',
                stage: 'saving',
                percent: 88,
                message: 'Saving & signing Kindle EPUB file…',
              });
              const { epubArtifactId } = cachedArtifactIdsForHash(epubContentHash);
              const epubArtifact = await storeSignedArtifact({
                ctx,
                ports: serverPorts,
                bytes: epubResult.bytes,
                fileName: epubResult.filename,
                nowMs,
                artifactId: epubArtifactId,
              });
              const epubManifest: CachedBookRenderManifest = {
                version: 1,
                contentHash: epubContentHash,
                compiledAt: nowIso,
                renderer: EPUB_IR_RENDERER_KIND,
                format: 'epub',
                spec: normalizedSpec,
                report: epubReport,
                interiorArtifactId: '',
                coverArtifactId: '',
                interiorBytes: 0,
                coverBytes: 0,
                epubArtifactId,
                epubBytes: epubResult.bytes.byteLength,
              };
              const epubManifestBody = new TextEncoder().encode(JSON.stringify(epubManifest));
              const epubManifestSha = await sha256Hex(epubManifestBody);
              await serverPorts.mediaStore.put({
                key: cacheManifestKey(epubContentHash),
                body: epubManifestBody.buffer.slice(0),
                contentType: 'application/json',
                sha256: epubManifestSha,
              });
              if (!normalizedSpec.branchId) {
                await serverPorts.mediaStore.put({
                  key: memberFormatCacheKey('epub'),
                  body: epubManifestBody.buffer.slice(0),
                  contentType: 'application/json',
                  sha256: epubManifestSha,
                });
              }
              return {
                cached: false,
                format: 'epub',
                content_hash: epubContentHash,
                compiled_at: nowIso,
                spec: normalizedSpec,
                report: epubReport,
                renderer: EPUB_IR_RENDERER_KIND,
                artifacts: {
                  interior_pdf_url: '',
                  cover_pdf_url: '',
                  interior_bytes: 0,
                  cover_bytes: 0,
                  epub_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${epubArtifact.token}`,
                  epub_bytes: epubResult.bytes.byteLength,
                  expires_at: epubArtifact.expiresAtIso,
                },
              };
            }

            const activePdfRenderer = resolvePdfRenderer({
              config,
              secrets,
              browserBinding: serverPorts.browserBinding,
            });
            if (!activePdfRenderer) {
              throw new KinloomHttpError(
                400,
                'PDF_RENDERER_UNCONFIGURED',
                'PDF book generation is not configured by your archive administrator yet.'
              );
            }

            const mediaBytesByFile = await probeArchiveMediaBytes({
              bundle: rawBundle,
              ports: serverPorts,
              origin: ctx.url.origin,
            });
            const volumePlan = planArchivalBookVolumes({
              bundle: rawBundle,
              siteConfig: ctx.siteConfig,
              mediaBytesByFile,
              options: {
                trimPreset: normalizedSpec.trimPreset,
                binding: normalizedSpec.binding,
                paperStock: normalizedSpec.paperStock,
                edition: 'public',
                includeLiving: false,
                allowLivingPortraits: false,
                branchId: normalizedSpec.branchId || undefined,
              },
            });
            const requestedVolumeNumber = parsed.data.volumeNumber;
            if (
              requestedVolumeNumber !== undefined &&
              (requestedVolumeNumber < 1 || requestedVolumeNumber > Math.max(1, volumePlan.totalVolumes))
            ) {
              throw new KinloomHttpError(
                422,
                'INVALID_VOLUME_NUMBER',
                `Requested volume ${requestedVolumeNumber} is out of range (1–${Math.max(1, volumePlan.totalVolumes)}).`
              );
            }
            const selectedVolume = volumePlan.isMultiVolume
              ? volumePlan.volumes[(requestedVolumeNumber ?? 1) - 1]
              : undefined;
            const volumePrefix = selectedVolume ? `${selectedVolume.title} · ` : '';
            const baseTitle = normalizedSpec.title || ctx.siteConfig.site.title || 'Family Archive';
            const effectiveSpec: NormalizedBookRenderSpec = selectedVolume
              ? {
                  ...normalizedSpec,
                  title: `${baseTitle} — ${selectedVolume.title}`,
                  subtitle: selectedVolume.subtitle,
                  volumeNumber: selectedVolume.volumeNumber,
                }
              : normalizedSpec;
            const targetBundle = selectedVolume
              ? filterBundleForBookVolume(rawBundle, selectedVolume.personIds)
              : rawBundle;

            const contentHash = await computeBookContentHash({
              bundle: targetBundle,
              siteConfig: ctx.siteConfig,
              spec: effectiveSpec,
              rendererKind: activePdfRenderer.adapterKind,
            });

            const cached = await loadCachedRenderManifest(serverPorts, cacheManifestKey(contentHash));
            if (cached && cached.spec.edition === 'public' && !cached.spec.includeLiving) {
              const [intHead, covHead] = await Promise.all([
                serverPorts.mediaStore.head(artifactMediaKey(cached.interiorArtifactId)),
                serverPorts.mediaStore.head(artifactMediaKey(cached.coverArtifactId)),
              ]);
              if (intHead.exists && covHead.exists) {
                const [interiorArtifact, coverArtifact] = await Promise.all([
                  signExistingArtifactToken({
                    ctx,
                    artifactId: cached.interiorArtifactId,
                    fileName: selectedVolume
                      ? `kinloom-book-${effectiveFormat}-vol-${selectedVolume.volumeNumber}-interior.pdf`
                      : 'kinloom-book-interior.pdf',
                    nowMs,
                  }),
                  signExistingArtifactToken({
                    ctx,
                    artifactId: cached.coverArtifactId,
                    fileName: selectedVolume
                      ? `kinloom-book-${effectiveFormat}-vol-${selectedVolume.volumeNumber}-cover.pdf`
                      : 'kinloom-book-cover.pdf',
                    nowMs,
                  }),
                ]);
                return {
                  cached: true,
                  format: effectiveFormat,
                  volume_number: selectedVolume?.volumeNumber ?? null,
                  total_volumes: volumePlan.totalVolumes,
                  volume_title: selectedVolume?.title ?? null,
                  content_hash: contentHash,
                  compiled_at: cached.compiledAt,
                  spec: cached.spec,
                  report: cached.report,
                  renderer: cached.renderer,
                  artifacts: {
                    interior_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${interiorArtifact.token}`,
                    cover_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${coverArtifact.token}`,
                    interior_bytes: cached.interiorBytes,
                    cover_bytes: cached.coverBytes,
                    expires_at: interiorArtifact.expiresAtIso,
                  },
                };
              }
            }

            const { bundle, imageDimensionsByFile } = await prepareBookMediaForServerRender({
              bundle: targetBundle,
              ctx,
              ports: serverPorts,
              nowMs,
              includeLiving: false,
              allowLivingPortraits: false,
              branchId: effectiveSpec.branchId || undefined,
              onProgress: (completed, total) => {
                const pct = total > 0 ? Math.min(34, 10 + Math.round((completed / total) * 24)) : 20;
                emitProgress?.({
                  type: 'progress',
                  stage: 'preparing_media',
                  percent: pct,
                  message: `${volumePrefix}Preparing archival photos & scans (${completed} of ${total})…`,
                  completed,
                  total,
                });
              },
            });

            emitProgress?.({
              type: 'progress',
              stage: 'typesetting',
              percent: 38,
              message: `${volumePrefix}Typesetting chapters, family trees, maps & indexes…`,
            });

            let compiled: ReturnType<typeof compileArchivalBook>;
            try {
              compiled = compileArchivalBook({
                bundle,
                siteConfig: ctx.siteConfig,
                options: {
                  title: effectiveSpec.title || undefined,
                  subtitle: effectiveSpec.subtitle || undefined,
                  trimPreset: effectiveSpec.trimPreset,
                  binding: effectiveSpec.binding,
                  paperStock: effectiveSpec.paperStock,
                  edition: 'public',
                  includeLiving: false,
                  allowLivingPortraits: false,
                  acknowledgeReviewFlags: true,
                  chapterGrouping: 'chronological',
                  branchId: effectiveSpec.branchId || undefined,
                  mediaBaseUrl: ctx.url.origin,
                  imageDimensionsByFile,
                  generatedAtIso: nowIso,
                  referenceYear: parseReferenceYear(nowIso),
                },
              });
            } catch (err) {
              throw wrapBookRenderError('typesetting the archival book layout', err);
            }

            const pageCount = compiled.report.counts.finalPageCount;
            const editionLabel =
              effectiveFormat === 'portrait-pdf' ? 'Portrait Print PDF' : 'Landscape Monograph PDF';
            emitProgress?.({
              type: 'progress',
              stage: 'rendering_interior',
              percent: 52,
              message: `${volumePrefix}Rendering ${pageCount}-page ${editionLabel} interior…`,
            });

            const { interiorArtifactId, coverArtifactId } = cachedArtifactIdsForHash(contentHash);
            let interiorBytesLen = 0;
            let interiorArtifact: {
              readonly artifactId: string;
              readonly token: string;
              readonly expiresAtIso: string;
            };

            // Keepalive progress heartbeat every 4s during Browser Rendering so the connection stays warm
            // and the user sees steady reassurance on large books.
            let heartbeatPct = 54;
            const heartbeatTimer = emitProgress
              ? setInterval(() => {
                  heartbeatPct = Math.min(78, heartbeatPct + 3);
                  emitProgress({
                    type: 'progress',
                    stage: 'rendering_interior',
                    percent: heartbeatPct,
                    message: `${volumePrefix}Rendering ${pageCount}-page ${editionLabel} interior…`,
                  });
                }, 4000)
              : null;

            try {
              const interiorPdf = await activePdfRenderer.renderInterior(compiled);
              interiorBytesLen = interiorPdf.byteLength;
              interiorArtifact = await storeSignedArtifact({
                ctx,
                ports: serverPorts,
                bytes: interiorPdf,
                fileName: 'kinloom-book-interior.pdf',
                nowMs,
                artifactId: interiorArtifactId,
              });
            } catch (err) {
              throw wrapBookRenderError(
                `rendering the ${pageCount}-page interior PDF`,
                err,
                pageCount,
                selectedVolume?.title
              );
            } finally {
              if (heartbeatTimer !== null) {
                clearInterval(heartbeatTimer);
              }
            }

            emitProgress?.({
              type: 'progress',
              stage: 'rendering_cover',
              percent: 84,
              message: `${volumePrefix}Rendering wrap-around ${editionLabel} cover…`,
            });

            let coverBytesLen = 0;
            let coverArtifact: {
              readonly artifactId: string;
              readonly token: string;
              readonly expiresAtIso: string;
            };
            try {
              const coverPdf = await activePdfRenderer.renderCover(compiled, compiled.report.coverDimensions);
              coverBytesLen = coverPdf.byteLength;
              coverArtifact = await storeSignedArtifact({
                ctx,
                ports: serverPorts,
                bytes: coverPdf,
                fileName: 'kinloom-book-cover.pdf',
                nowMs,
                artifactId: coverArtifactId,
              });
            } catch (err) {
              throw wrapBookRenderError(
                'rendering the wrap-around cover PDF',
                err,
                pageCount,
                selectedVolume?.title
              );
            }

            emitProgress?.({
              type: 'progress',
              stage: 'saving',
              percent: 94,
              message: `${volumePrefix}Caching edition & preparing download links…`,
            });

            const memberFmtManifest: CachedBookRenderManifest = {
              version: 1,
              contentHash,
              compiledAt: nowIso,
              renderer: activePdfRenderer.adapterKind,
              format: effectiveFormat,
              spec: effectiveSpec,
              report: compiled.report,
              interiorArtifactId,
              coverArtifactId,
              interiorBytes: interiorBytesLen,
              coverBytes: coverBytesLen,
            };
            await saveCachedRenderManifest(serverPorts, memberFmtManifest, {
              updateLatestPointer: !selectedVolume && !effectiveSpec.branchId,
            });
            const fmtBody = new TextEncoder().encode(JSON.stringify(memberFmtManifest));
            const fmtSha = await sha256Hex(fmtBody);
            if (selectedVolume) {
              await serverPorts.mediaStore.put({
                key: memberVolumeCacheKey(
                  effectiveFormat,
                  effectiveSpec.branchId,
                  selectedVolume.volumeNumber
                ),
                body: fmtBody.buffer.slice(0),
                contentType: 'application/json',
                sha256: fmtSha,
              });
            } else if (!effectiveSpec.branchId) {
              await serverPorts.mediaStore.put({
                key: memberFormatCacheKey(effectiveFormat),
                body: fmtBody.buffer.slice(0),
                contentType: 'application/json',
                sha256: fmtSha,
              });
            }

            return {
              cached: false,
              format: effectiveFormat,
              volume_number: selectedVolume?.volumeNumber ?? null,
              total_volumes: volumePlan.totalVolumes,
              volume_title: selectedVolume?.title ?? null,
              content_hash: contentHash,
              compiled_at: nowIso,
              spec: effectiveSpec,
              report: compiled.report,
              renderer: activePdfRenderer.adapterKind,
              artifacts: {
                interior_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${interiorArtifact.token}`,
                cover_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${coverArtifact.token}`,
                interior_bytes: interiorBytesLen,
                cover_bytes: coverBytesLen,
                expires_at: interiorArtifact.expiresAtIso,
              },
            };
          };

          if (!wantsStream) {
            const payload = await runMemberCompile();
            return jsonResponse(payload, 200, { 'cache-control': 'no-store' });
          }

          const encoder = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              const sendLine = (obj: unknown): void => {
                try {
                  controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
                } catch {
                  // Stream already closed by client.
                }
              };
              try {
                const payload = await runMemberCompile((evt) => {
                  sendLine(evt);
                });
                sendLine({ type: 'result', data: payload });
              } catch (err) {
                const httpErr =
                  err instanceof KinloomHttpError
                    ? err
                    : wrapBookRenderError('generating the family book', err);
                sendLine({
                  type: 'error',
                  status: httpErr.status,
                  code: httpErr.code,
                  message: httpErr.message,
                });
              } finally {
                try {
                  controller.close();
                } catch {
                  // Already closed.
                }
              }
            },
          });

          return new Response(stream, {
            status: 200,
            headers: {
              'content-type': 'application/x-ndjson; charset=utf-8',
              'cache-control': 'no-store',
              'x-content-type-options': 'nosniff',
            },
          });
        },
      },
      {
        method: 'POST',
        pathPrefix: BOOK_PUBLISHING_ESTIMATE_ROUTE,
        minRole: 'admin',
        async handle(ctx): Promise<Response> {
          if (ctx.url.pathname.replace(/\/+$/, '') !== BOOK_PUBLISHING_ESTIMATE_ROUTE) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route POST ${ctx.url.pathname} was not found.`);
          }
          let rawBody: unknown;
          try {
            rawBody = await ctx.request.json();
          } catch {
            throw new KinloomHttpError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
          }
          const parsed = EstimateBookRequestSchema.safeParse(rawBody);
          if (!parsed.success) {
            throw new KinloomHttpError(
              422,
              'VALIDATION_ERROR',
              parsed.error.issues[0]?.message ?? 'Invalid cost estimate request.'
            );
          }

          const serverPorts = ctx.ports as KinloomServerPorts;
          const state = await loadEffectiveConfigAndSecrets(serverPorts);
          const provider = resolvePublisherProvider(state);
          const spec: BookPhysicalSpec = {
            trimPreset: parsed.data.trimPreset ?? state.config.defaultTrimPreset,
            binding: parsed.data.binding ?? state.config.defaultBinding,
            paperStock: parsed.data.paperStock ?? state.config.defaultPaperStock,
            interiorPageCount:
              parsed.data.interiorPageCount % 2 === 0
                ? parsed.data.interiorPageCount
                : parsed.data.interiorPageCount + 1,
          };

          const [coverDimensions, quote] = await Promise.all([
            provider.getCoverDimensions(spec),
            provider.estimateCost({
              spec,
              quantity: parsed.data.quantity,
              shippingAddress: parsed.data.shippingAddress,
              shippingLevel: parsed.data.shippingLevel ?? state.config.defaultShippingLevel,
            }),
          ]);

          return jsonResponse({ quote, cover_dimensions: coverDimensions }, 200, {
            'cache-control': 'no-store',
          });
        },
      },
      {
        method: 'POST',
        pathPrefix: BOOK_PUBLISHING_JOBS_ROUTE,
        minRole: 'admin',
        async handle(ctx): Promise<Response> {
          if (ctx.url.pathname.replace(/\/+$/, '') !== BOOK_PUBLISHING_JOBS_ROUTE) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route POST ${ctx.url.pathname} was not found.`);
          }
          let rawBody: unknown;
          try {
            rawBody = await ctx.request.json();
          } catch {
            throw new KinloomHttpError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
          }
          const parsed = CreatePrintJobRequestSchema.safeParse(rawBody);
          if (!parsed.success) {
            throw new KinloomHttpError(
              422,
              'VALIDATION_ERROR',
              parsed.error.issues[0]?.message ?? 'Invalid print job request.'
            );
          }

          const serverPorts = ctx.ports as KinloomServerPorts;
          const state = await loadEffectiveConfigAndSecrets(serverPorts);
          const provider = resolvePublisherProvider(state);

          if (!provider.sandbox && parsed.data.confirmProduction !== true) {
            throw new KinloomHttpError(
              422,
              'PRODUCTION_CONFIRMATION_REQUIRED',
              'Live production print orders require explicit confirmProduction=true.'
            );
          }

          const contactEmail =
            parsed.data.contactEmail ??
            state.config.contactEmail ??
            (ctx.principal.kind === 'user' ? ctx.principal.email : '');
          if (!contactEmail) {
            throw new KinloomHttpError(
              422,
              'CONTACT_EMAIL_REQUIRED',
              'Provide a contactEmail or configure Publisher Contact Email in Admin Plugin Settings.'
            );
          }

          const rawBundle = await loadArchiveBundleForBook(serverPorts, ctx.siteConfig);
          const nowIso = serverPorts.clock.nowIso();
          const nowMs = Date.parse(nowIso) || Date.now();
          const { bundle, imageDimensionsByFile } = await prepareBookMediaForServerRender({
            bundle: rawBundle,
            ctx,
            ports: serverPorts,
            nowMs,
            includeLiving: parsed.data.includeLiving,
            allowLivingPortraits: parsed.data.allowLivingPortraits,
            branchId: parsed.data.branchId,
          });

          let compiled: ReturnType<typeof compileArchivalBook>;
          try {
            compiled = compileArchivalBook({
              bundle,
              siteConfig: ctx.siteConfig,
              options: {
                title: parsed.data.title,
                subtitle: parsed.data.subtitle,
                dedication: parsed.data.dedication,
                trimPreset: parsed.data.trimPreset ?? state.config.defaultTrimPreset,
                binding: parsed.data.binding ?? state.config.defaultBinding,
                paperStock: parsed.data.paperStock ?? state.config.defaultPaperStock,
                edition: parsed.data.edition ?? 'public',
                includeLiving: parsed.data.includeLiving,
                allowLivingPortraits: parsed.data.allowLivingPortraits,
                acknowledgeReviewFlags: parsed.data.acknowledgeReviewFlags,
                branchId: parsed.data.branchId,
                rootPersonId: parsed.data.rootPersonId,
                proofMarks: false,
                mediaBaseUrl: ctx.url.origin,
                imageDimensionsByFile,
                generatedAtIso: nowIso,
                referenceYear: parseReferenceYear(nowIso),
              },
            });
          } catch (err) {
            mapPrivacyError(err);
          }

          const authoritativeCover = await provider.getCoverDimensions(compiled.report.spec);
          const activePdfRenderer = requirePdfRenderer({
            ...state,
            browserBinding: serverPorts.browserBinding,
          });
          const [interiorPdf, coverPdf] = await Promise.all([
            activePdfRenderer.renderInterior(compiled),
            activePdfRenderer.renderCover(compiled, authoritativeCover),
          ]);

          const externalId = `kinloom-book-${randomBase64Url(8)}`;
          const [interiorArtifact, coverArtifact] = await Promise.all([
            storeSignedArtifact({
              ctx,
              ports: serverPorts,
              bytes: interiorPdf,
              fileName: `${externalId}-interior.pdf`,
              nowMs,
            }),
            storeSignedArtifact({
              ctx,
              ports: serverPorts,
              bytes: coverPdf,
              fileName: `${externalId}-cover.pdf`,
              nowMs,
            }),
          ]);
          const createdArtifactIds = [interiorArtifact.artifactId, coverArtifact.artifactId];

          const interiorPdfUrl = `${ctx.url.origin}${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${interiorArtifact.token}`;
          const coverPdfUrl = `${ctx.url.origin}${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${coverArtifact.token}`;

          const validation = await provider.validateInteriorAndCover({
            spec: compiled.report.spec,
            interiorPdfUrl,
            coverPdfUrl,
          });
          if (!validation.interior.ok || !validation.cover.ok) {
            await deleteArtifactObjects(serverPorts, createdArtifactIds);
            throw new KinloomHttpError(
              422,
              'BOOK_PREFLIGHT_FAILED',
              'Publisher preflight validation failed.',
              {
                interior: validation.interior,
                cover: validation.cover,
              }
            );
          }

          const job = await provider.createPrintJob({
            externalId,
            title: compiled.report.title,
            contactEmail,
            spec: compiled.report.spec,
            quantity: parsed.data.quantity,
            interiorPdfUrl,
            coverPdfUrl,
            shippingAddress: parsed.data.shippingAddress,
            shippingLevel: parsed.data.shippingLevel ?? state.config.defaultShippingLevel,
          });

          const jobsStore = resolveJobsStore(ctx);
          await jobsStore.upsertJob(job, createdArtifactIds);

          return jsonResponse(
            {
              job,
              validation,
              report: compiled.report,
            },
            201,
            { 'cache-control': 'no-store' }
          );
        },
      },
      {
        method: 'GET',
        pathPrefix: BOOK_PUBLISHING_JOBS_ROUTE,
        minRole: 'admin',
        async handle(ctx): Promise<Response> {
          const cleanPath = ctx.url.pathname.replace(/\/+$/, '');
          const jobsStore = resolveJobsStore(ctx);
          if (cleanPath === BOOK_PUBLISHING_JOBS_ROUTE) {
            const jobs = await jobsStore.listJobs();
            return jsonResponse({ jobs }, 200, {
              'cache-control': 'no-store',
            });
          }
          if (!cleanPath.startsWith(`${BOOK_PUBLISHING_JOBS_ROUTE}/`)) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
          }
          const jobId = decodeURIComponent(cleanPath.slice(BOOK_PUBLISHING_JOBS_ROUTE.length + 1));
          if (!jobId || jobId.includes('/')) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
          }

          const serverPorts = ctx.ports as KinloomServerPorts;
          const state = await loadEffectiveConfigAndSecrets(serverPorts);
          const provider = resolvePublisherProvider(state);
          const existingRow = await jobsStore.getJob(jobId);
          const existing = existingRow?.job;
          try {
            const refreshed = await provider.getPrintJobStatus(jobId);
            const merged: BookPrintJobRecord = existing
              ? {
                  ...existing,
                  status: refreshed.status,
                  statusDetail: refreshed.statusDetail ?? existing.statusDetail,
                  trackingUrls:
                    refreshed.trackingUrls.length > 0 ? refreshed.trackingUrls : existing.trackingUrls,
                  updatedAt: refreshed.updatedAt,
                }
              : refreshed;
            await jobsStore.upsertJob(merged);
            return jsonResponse({ job: merged }, 200, { 'cache-control': 'no-store' });
          } catch (err) {
            if (existing) {
              return jsonResponse({ job: existing }, 200, { 'cache-control': 'no-store' });
            }
            throw new KinloomHttpError(
              404,
              'PRINT_JOB_NOT_FOUND',
              err instanceof Error ? err.message : `Print job '${jobId}' was not found.`
            );
          }
        },
      },
      {
        // Serves a single key-scoped archival raster image for server-side book rendering.
        // Enforces living-person privacy pre-filtering against raw repository state unless
        // the token was minted with `includeLiving: true` on a private archive that allows
        // living portraits; always fails closed with 404 for living-linked blobs otherwise.
        method: 'GET',
        pathPrefix: BOOK_PUBLISHING_MEDIA_ROUTE,
        minRole: 'public',
        async handle(ctx): Promise<Response> {
          const cleanPath = ctx.url.pathname.replace(/\/+$/, '');
          if (!cleanPath.startsWith(`${BOOK_PUBLISHING_MEDIA_ROUTE}/`)) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
          }
          const rest = cleanPath.slice(BOOK_PUBLISHING_MEDIA_ROUTE.length + 1);
          const firstSlash = rest.indexOf('/');
          if (firstSlash <= 0 || firstSlash >= rest.length - 1) {
            throw new KinloomHttpError(401, 'INVALID_MEDIA_TOKEN', 'Book media token is invalid or missing.');
          }
          const token = rest.slice(0, firstSlash);
          const rawKey = rest.slice(firstSlash + 1);
          const serverPorts = ctx.ports as KinloomServerPorts;
          const nowMs = Date.parse(serverPorts.clock.nowIso()) || Date.now();
          const verified = await verifyBookMediaToken(ctx, token, nowMs);
          if (!verified) {
            throw new KinloomHttpError(401, 'INVALID_MEDIA_TOKEN', 'Book media token is invalid or expired.');
          }
          let storeKey: string;
          try {
            storeKey = rawKey
              .split('/')
              .map((seg) => decodeURIComponent(seg))
              .join('/');
          } catch {
            throw new KinloomHttpError(400, 'INVALID_MEDIA_KEY', 'Malformed media key.');
          }
          if (!isValidBookMediaStoreKey(storeKey)) {
            throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
          }
          if (verified.key !== storeKey) {
            throw new KinloomHttpError(
              403,
              'MEDIA_TOKEN_KEY_MISMATCH',
              'Book media token is not valid for the requested media key.'
            );
          }
          const mustRedactLiving =
            !verified.includeLiving || ctx.mode === 'public' || ctx.siteConfig.privacy.stripLivingPortraits;
          if (mustRedactLiving) {
            const isLivingLinked = await isMediaBlobLinkedToLiving(serverPorts.repository, `/${storeKey}`);
            if (isLivingLinked) {
              throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
            }
          }
          const stored = await serverPorts.mediaStore.get(storeKey);
          if (!stored) {
            throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
          }
          const mime =
            (stored.contentType || inferImageMimeFromPath(storeKey) || '')
              .split(';')[0]
              ?.trim()
              .toLowerCase() ?? '';
          if (!mime.startsWith('image/') || mime === 'image/svg+xml') {
            throw new KinloomHttpError(404, 'NOT_FOUND', 'Media object was not found.');
          }
          return new Response(stored.body, {
            status: 200,
            headers: {
              'content-type': mime,
              'cache-control': 'private, no-store',
              'content-security-policy': MEDIA_CONTENT_SECURITY_POLICY,
              'x-content-type-options': 'nosniff',
            },
          });
        },
      },
      {
        method: 'GET',
        pathPrefix: BOOK_PUBLISHING_ARTIFACTS_ROUTE,
        minRole: 'public',
        async handle(ctx): Promise<Response> {
          const cleanPath = ctx.url.pathname.replace(/\/+$/, '');
          if (!cleanPath.startsWith(`${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/`)) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
          }
          const token = cleanPath.slice(BOOK_PUBLISHING_ARTIFACTS_ROUTE.length + 1);
          const serverPorts = ctx.ports as KinloomServerPorts;
          const nowMs = Date.parse(serverPorts.clock.nowIso()) || Date.now();
          const verified = await verifyArtifactToken(ctx, serverPorts, token, nowMs);
          if (!verified) {
            throw new KinloomHttpError(
              401,
              'INVALID_ARTIFACT_TOKEN',
              'Book artifact token is invalid, expired, or revoked.'
            );
          }
          const stored = await serverPorts.mediaStore.get(artifactMediaKey(verified.artifactId));
          if (!stored) {
            throw new KinloomHttpError(
              401,
              'INVALID_ARTIFACT_TOKEN',
              'Book artifact token is invalid, expired, or revoked.'
            );
          }
          const isEpub = verified.fileName.endsWith('.epub') || verified.artifactId.endsWith('_epub');
          const forceDownload = ctx.url.searchParams.get('download') === '1';
          const isAttachment = isEpub || forceDownload;
          return new Response(stored.body, {
            status: 200,
            headers: {
              'content-type': isEpub ? 'application/epub+zip' : 'application/pdf',
              'content-disposition': `${isAttachment ? 'attachment' : 'inline'}; filename="${verified.fileName}"`,
              ...(isAttachment ? {} : { 'content-security-policy': PDF_MEDIA_CONTENT_SECURITY_POLICY }),
              'cache-control': 'private, no-store',
              'x-robots-tag': 'noindex, nofollow',
            },
          });
        },
      },
      {
        method: 'POST',
        pathPrefix: BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE,
        minRole: 'public',
        async handle(ctx): Promise<Response> {
          if (ctx.url.pathname.replace(/\/+$/, '') !== BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE) {
            throw new KinloomHttpError(404, 'NOT_FOUND', `Route POST ${ctx.url.pathname} was not found.`);
          }
          const rawBytes = new Uint8Array(await ctx.request.arrayBuffer());
          const serverPorts = ctx.ports as KinloomServerPorts;
          const state = await loadEffectiveConfigAndSecrets(serverPorts);

          const verifier =
            state.config.publisherProvider === 'lulu' &&
            state.secrets.luluClientId &&
            state.secrets.luluClientSecret
              ? resolvePublisherProvider(state)
              : createMockBookPublisherAdapter({
                  webhookSecret: state.secrets.luluWebhookSecret ?? undefined,
                });

          const verified = verifier.verifyWebhookSignature
            ? await verifier.verifyWebhookSignature(rawBytes, ctx.request.headers)
            : false;
          if (!verified) {
            throw new KinloomHttpError(
              401,
              'INVALID_WEBHOOK_SIGNATURE',
              'Webhook signature verification failed.'
            );
          }

          let rawJson: unknown;
          try {
            rawJson = JSON.parse(new TextDecoder().decode(rawBytes));
          } catch {
            throw new KinloomHttpError(400, 'INVALID_JSON', 'Webhook body must be valid JSON.');
          }
          const parsed = LuluWebhookPayloadSchema.safeParse(rawJson);
          if (!parsed.success || !parsed.data.data) {
            return jsonResponse({ accepted: true, updated: false }, 200, { 'cache-control': 'no-store' });
          }

          const jobId = parsed.data.data.id;
          const rawStatus = parsed.data.data.status;
          const statusName = typeof rawStatus === 'string' ? rawStatus : (rawStatus?.name ?? 'CREATED');
          const statusDetail = typeof rawStatus === 'object' ? rawStatus?.message : undefined;
          const mappedStatus = mapLuluStatusToBookPrintJobStatus(statusName);
          const trackingUrls = (parsed.data.data.line_items ?? []).flatMap((li) => li.tracking_urls ?? []);
          const nowIso = serverPorts.clock.nowIso();

          const jobsStore = resolveJobsStore(ctx);
          const existingRow = await jobsStore.getJob(jobId);
          const existing = existingRow?.job;
          if (existing) {
            await jobsStore.upsertJob({
              ...existing,
              status: mappedStatus,
              statusDetail: statusDetail ?? existing.statusDetail,
              trackingUrls: trackingUrls.length > 0 ? trackingUrls : existing.trackingUrls,
              updatedAt: nowIso,
            });
          } else {
            const defaultSpec: BookPhysicalSpec = {
              trimPreset: state.config.defaultTrimPreset,
              binding: state.config.defaultBinding,
              paperStock: state.config.defaultPaperStock,
              interiorPageCount: 24,
            };
            const offlineCover = computeCoverDimensionsOffline(
              defaultSpec,
              resolveLuluPodPackageId(defaultSpec)
            );
            await jobsStore.upsertJob({
              providerId: resolveActivePublisherLabel(state.config),
              jobId,
              externalId: jobId,
              title: `Print Job ${jobId} (${offlineCover.providerSku})`,
              status: mappedStatus,
              statusDetail,
              trackingUrls,
              sandbox: state.config.environment === 'sandbox',
              quantity: 1,
              spec: defaultSpec,
              updatedAt: nowIso,
            });
          }

          // Revoke single-job capability artifact URLs as soon as publisher has ingested files.
          if (
            mappedStatus === 'ready_for_production' ||
            mappedStatus === 'in_production' ||
            mappedStatus === 'shipped' ||
            mappedStatus === 'canceled' ||
            mappedStatus === 'rejected'
          ) {
            const artifactIds = await jobsStore.clearArtifactIds(jobId);
            await deleteArtifactObjects(serverPorts, artifactIds);
          }

          return jsonResponse(
            {
              accepted: true,
              updated: true,
              job_id: jobId,
              status: mappedStatus,
            },
            200,
            { 'cache-control': 'no-store' }
          );
        },
      },
    ],
  };
}
