import {
  type ArchiveBundle,
  asSha256Hex,
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookBackendContext,
  type BookBackendScheduleUpdate,
  BookBackendScheduleUpdateSchema,
  type BookBackendSyncDeploymentRequest,
  BookBackendSyncDeploymentRequestSchema,
  type BookBackendTriggerRequest,
  BookBackendTriggerRequestSchema,
  type BookContentHashSiteConfigSlice,
  type BookPublishedArtifactEntry,
  BookPublishedArtifactFormatSchema,
  BookPublishedArtifactKindSchema,
  BookPublishedChapterOutlineEntrySchema,
  type BookPublishedManifest,
  type BookPublishingBackend,
  computeBookConfigHash,
  computeBookContentHash,
  isSafeSameOriginRelativePath,
  type KinloomServerPluginContext,
  type KinloomServerPluginRoute,
} from '@kinloom/core';
import { z } from 'zod';
import { sha256Bytes, toHex } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import { jsonResponse } from '../../http/httpPrimitives.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import {
  MEDIA_CONTENT_SECURITY_POLICY,
  PDF_MEDIA_CONTENT_SECURITY_POLICY,
} from '../../http/securityHeaders.js';
import { isMediaBlobLinkedToLiving, isSafeRelativeMediaKey } from '../../services/mediaService.js';
import type {
  BookContentHashCacheEntry,
  BookPublishingStateRecord,
  BookPublishingStateStore,
} from './stateStore.js';
import { BOOK_PUBLISHING_ROUTE_PREFIX } from './types.js';

export const BOOK_PUBLISHING_BUILD_CHECK_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/build-check`;
export const BOOK_PUBLISHING_BUNDLE_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/bundle`;
export const BOOK_PUBLISHING_CI_MEDIA_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/ci-media`;
export const BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/artifacts/upload`;
export const BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/artifacts/multipart/start`;
export const BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/artifacts/multipart/part`;
export const BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/artifacts/multipart/complete`;
export const BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/artifacts/multipart/abort`;
export const BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/artifacts/publish`;
export const BOOK_PUBLISHING_PREBUILT_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/prebuilt`;
export const BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/prebuilt/download`;
export const BOOK_PUBLISHING_BACKEND_TRIGGER_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/backend/trigger`;
export const BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/backend/schedule`;
export const BOOK_PUBLISHING_BACKEND_HEALTH_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/backend/health`;
export const BOOK_PUBLISHING_BACKEND_SETUP_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/backend/setup`;
export const BOOK_PUBLISHING_BACKEND_SYNC_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/backend/sync`;

const PUBLISH_CONTENT_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/i;
const PUBLISH_ARTIFACT_FILENAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(pdf|epub|zip)$/;
const SHORT_HEX_HASH_PATTERN = /^[0-9a-f]{16}$/;
const SHA256_HEX_64_PATTERN = /^[0-9a-f]{64}$/i;
const MAX_SINGLE_ARTIFACT_UPLOAD_BYTES = 45 * 1024 * 1024;
const MAX_MULTIPART_PART_BYTES = 30 * 1024 * 1024;
const BOOK_PUBLISH_R2_CONCURRENCY = 6;

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  let nextIndex = 0;
  let hasError = false;
  let firstError: unknown = null;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const runners = Array.from({ length: workerCount }, async () => {
    while (!hasError && nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item === undefined) {
        continue;
      }
      try {
        await worker(item, current);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        break;
      }
    }
  });
  await Promise.all(runners);
  if (hasError) {
    throw firstError;
  }
}

const CI_MEDIA_EXT_TO_MIME: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};

function isValidBookCiMediaStoreKey(storeKey: string): boolean {
  if (storeKey.startsWith('media/')) {
    return isSafeRelativeMediaKey(storeKey.slice('media/'.length));
  }
  if (storeKey.startsWith('sources/')) {
    return isSafeRelativeMediaKey(storeKey.slice('sources/'.length));
  }
  return false;
}

function inferCiImageMimeFromPath(rawPath: string): string {
  const clean = rawPath.split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx < 0) return '';
  return CI_MEDIA_EXT_TO_MIME[clean.slice(dotIdx + 1)] ?? '';
}

type BookArtifactContentType = 'application/pdf' | 'application/epub+zip' | 'application/zip';
type BookArtifactExtension = '.pdf' | '.epub' | '.zip';

function expectedArtifactContentType(filename: string): BookArtifactContentType {
  if (filename.endsWith('.epub')) return 'application/epub+zip';
  if (filename.endsWith('.zip')) return 'application/zip';
  return 'application/pdf';
}

function expectedDownloadExtensionForEntry(
  entry: Pick<BookPublishedArtifactEntry, 'format' | 'kind'>
): BookArtifactExtension {
  if (entry.format === 'epub-bundle' || entry.kind === 'epub-bundle') {
    return '.zip';
  }
  if (entry.format === 'epub' || entry.kind === 'epub') {
    return '.epub';
  }
  return '.pdf';
}

/**
 * Living-person privacy gate for prebuilt book manifests:
 * - `private` archives (already gated behind member authentication) may serve
 *   both `private` and `public` manifests, as well as legacy untagged manifests.
 * - Non-private (`public`) archives fail closed and only expose manifests
 *   explicitly tagged with `edition === 'public'`, withholding `private` and
 *   untagged legacy manifests until a public-edition book is published.
 */
function isManifestAllowedForSiteMode(
  manifest: BookPublishedManifest | null | undefined,
  mode: KinloomServerPluginContext['mode']
): boolean {
  if (mode === 'private') {
    return true;
  }
  return manifest?.edition === 'public';
}

function parseOptionalSha256Header(rawHeader: string | null): ReturnType<typeof asSha256Hex> | undefined {
  if (!rawHeader) return undefined;
  const trimmed = rawHeader.trim();
  if (!trimmed) return undefined;
  const hex = trimmed.toLowerCase().startsWith('sha256:') ? trimmed.slice('sha256:'.length) : trimmed;
  if (!SHA256_HEX_64_PATTERN.test(hex)) {
    throw new KinloomHttpError(
      400,
      'INVALID_UPLOAD_SHA256',
      'x-kinloom-sha256 header must be a 64-character hex SHA-256 digest.'
    );
  }
  return asSha256Hex(hex.toLowerCase());
}

function parseOptionalContentLength(rawHeader: string | null, maxBytes: number): number | undefined {
  if (!rawHeader) return undefined;
  const trimmed = rawHeader.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) {
    throw new KinloomHttpError(
      400,
      'INVALID_CONTENT_LENGTH',
      'Content-Length header must be a positive integer.'
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new KinloomHttpError(
      400,
      'INVALID_CONTENT_LENGTH',
      'Content-Length header must be a positive integer.'
    );
  }
  if (parsed > maxBytes) {
    throw new KinloomHttpError(
      413,
      'UPLOAD_TOO_LARGE',
      `Upload body size ${parsed} exceeds maximum allowed ${maxBytes} bytes.`
    );
  }
  return parsed;
}

function parseRequiredArtifactQueryKey(url: URL): {
  readonly contentHash: string;
  readonly filename: string;
  readonly r2Key: string;
} {
  const contentHash = url.searchParams.get('contentHash')?.trim() ?? '';
  const filename = url.searchParams.get('filename')?.trim() ?? '';
  if (!PUBLISH_CONTENT_HASH_PATTERN.test(contentHash)) {
    throw new KinloomHttpError(
      400,
      'INVALID_PUBLISH_PAYLOAD',
      'contentHash must match sha256:<64 hex characters>.'
    );
  }
  const r2Key = buildSafeBookArtifactKey(contentHash, filename);
  return { contentHash, filename, r2Key };
}

function isValidArtifactFilename(filename: string): boolean {
  return PUBLISH_ARTIFACT_FILENAME_PATTERN.test(filename) && !filename.includes('..');
}

function buildSafeBookArtifactKey(contentHash: string, filename: string): string {
  const shortHash = contentHash.slice('sha256:'.length, 'sha256:'.length + 16).toLowerCase();
  if (!SHORT_HEX_HASH_PATTERN.test(shortHash) || !isValidArtifactFilename(filename)) {
    throw new KinloomHttpError(
      400,
      'INVALID_PUBLISH_PAYLOAD',
      'Invalid book artifact storage key components.'
    );
  }
  const r2Key = `books/${shortHash}/${filename}`;
  if (!r2Key.startsWith('books/') || r2Key.includes('..') || r2Key.includes('\\')) {
    throw new KinloomHttpError(
      400,
      'INVALID_PUBLISH_PAYLOAD',
      'Computed book artifact storage key failed safety validation.'
    );
  }
  return r2Key;
}

function sanitizeDownloadFilename(rawFilename: string, expectedExtension: BookArtifactExtension): string {
  if (isValidArtifactFilename(rawFilename) && rawFilename.endsWith(expectedExtension)) {
    return rawFilename;
  }
  const basename = rawFilename.split(/[/\\]/).at(-1) ?? '';
  const withoutExtension = basename.replace(/\.(?:pdf|epub|zip)$/i, '');
  const cleaned = withoutExtension
    .replaceAll(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
    .slice(0, 100);
  const safeStem = cleaned.length > 0 ? cleaned : 'book';
  return `${safeStem}${expectedExtension}`;
}

const PublishArtifactBaseSchema = z.object({
  artifactId: z.string().min(1),
  format: BookPublishedArtifactFormatSchema,
  kind: BookPublishedArtifactKindSchema,
  volumeNumber: z.number().int().min(1),
  totalVolumes: z.number().int().min(1),
  volumeTitle: z.string().min(1),
  filename: z.string().refine(isValidArtifactFilename, {
    message: 'Artifact filename must be a safe basename ending in .pdf, .epub, or .zip.',
  }),
  contentType: z.enum(['application/pdf', 'application/epub+zip', 'application/zip']),
  pageCount: z.number().int().min(0).optional(),
  coverPreviewUrl: z
    .string()
    .min(1)
    .refine((value) => isSafeSameOriginRelativePath(value), {
      message: 'coverPreviewUrl must be a safe same-origin relative path.',
    })
    .optional(),
  chapterSummaries: z.array(BookPublishedChapterOutlineEntrySchema).optional(),
  epubVolumeCount: z.number().int().min(1).optional(),
  kindleCompatible: z.boolean().optional(),
});

const PublishArtifactItemSchema = z
  .union([
    PublishArtifactBaseSchema.extend({
      preuploaded: z.literal(true),
      byteLength: z.number().int().min(1),
      sha256: z.string().regex(PUBLISH_CONTENT_HASH_PATTERN, {
        message: 'Pre-uploaded artifact sha256 must match sha256:<64 hex characters>.',
      }),
    }),
    PublishArtifactBaseSchema.extend({
      preuploaded: z.literal(false).optional(),
      contentBase64: z.string().min(1),
    }),
  ])
  .superRefine((item, ctx) => {
    const isZipBundle = item.format === 'epub-bundle' || item.kind === 'epub-bundle';
    const isEpubFormat = item.format === 'epub' || item.kind === 'epub';
    const expectedExtension: BookArtifactExtension = isZipBundle ? '.zip' : isEpubFormat ? '.epub' : '.pdf';
    const expectedContentType: BookArtifactContentType = isZipBundle
      ? 'application/zip'
      : isEpubFormat
        ? 'application/epub+zip'
        : 'application/pdf';

    if (isZipBundle) {
      if (item.format !== 'epub-bundle' || item.kind !== 'epub-bundle') {
        ctx.addIssue({
          code: 'custom',
          path: ['kind'],
          message: "EPUB bundle artifacts require both format 'epub-bundle' and kind 'epub-bundle'.",
        });
      }
      if (item.volumeNumber !== 1 || item.totalVolumes !== 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['volumeNumber'],
          message:
            'EPUB bundle artifacts require volumeNumber 1 and totalVolumes 1 (use epubVolumeCount for volume count).',
        });
      }
    } else if (isEpubFormat) {
      if (item.format !== 'epub' || item.kind !== 'epub') {
        ctx.addIssue({
          code: 'custom',
          path: ['kind'],
          message: "EPUB artifacts require both format 'epub' and kind 'epub'.",
        });
      }
    } else if (item.kind !== 'interior' && item.kind !== 'cover') {
      ctx.addIssue({
        code: 'custom',
        path: ['kind'],
        message: `PDF format '${item.format}' requires kind 'interior' or 'cover'.`,
      });
    }

    if (item.volumeNumber > item.totalVolumes) {
      ctx.addIssue({
        code: 'custom',
        path: ['volumeNumber'],
        message: `Artifact volumeNumber (${item.volumeNumber}) must not exceed totalVolumes (${item.totalVolumes}).`,
      });
    }

    if (!item.filename.endsWith(expectedExtension)) {
      ctx.addIssue({
        code: 'custom',
        path: ['filename'],
        message: `Artifact format '${item.format}' requires a filename ending in '${expectedExtension}'.`,
      });
    }
    if (item.contentType !== expectedContentType) {
      ctx.addIssue({
        code: 'custom',
        path: ['contentType'],
        message: `Artifact format '${item.format}' requires contentType '${expectedContentType}'.`,
      });
    }
  });

const MultipartStartPayloadSchema = z
  .object({
    contentHash: z.string().regex(PUBLISH_CONTENT_HASH_PATTERN, {
      message: 'contentHash must match sha256:<64 hex characters>.',
    }),
    filename: z.string().refine(isValidArtifactFilename, {
      message: 'Artifact filename must be a safe basename ending in .pdf, .epub, or .zip.',
    }),
    contentType: z.enum(['application/pdf', 'application/epub+zip', 'application/zip']),
    sha256: z
      .string()
      .regex(PUBLISH_CONTENT_HASH_PATTERN, {
        message: 'sha256 must match sha256:<64 hex characters>.',
      })
      .optional(),
  })
  .superRefine((item, ctx) => {
    const expectedType = expectedArtifactContentType(item.filename);
    if (item.contentType !== expectedType) {
      ctx.addIssue({
        code: 'custom',
        path: ['contentType'],
        message: `Artifact '${item.filename}' requires contentType '${expectedType}'.`,
      });
    }
  });

const MultipartCompletePayloadSchema = z.object({
  contentHash: z.string().regex(PUBLISH_CONTENT_HASH_PATTERN, {
    message: 'contentHash must match sha256:<64 hex characters>.',
  }),
  filename: z.string().refine(isValidArtifactFilename, {
    message: 'Artifact filename must be a safe basename ending in .pdf, .epub, or .zip.',
  }),
  uploadId: z.string().min(1),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1).max(10000),
        etag: z.string().min(1),
      })
    )
    .min(1),
});

const MultipartAbortPayloadSchema = z.object({
  contentHash: z.string().regex(PUBLISH_CONTENT_HASH_PATTERN, {
    message: 'contentHash must match sha256:<64 hex characters>.',
  }),
  filename: z.string().refine(isValidArtifactFilename, {
    message: 'Artifact filename must be a safe basename ending in .pdf, .epub, or .zip.',
  }),
  uploadId: z.string().min(1),
});

const PublishArtifactsPayloadSchema = z.object({
  contentHash: z.string().regex(PUBLISH_CONTENT_HASH_PATTERN, {
    message: 'contentHash must match sha256:<64 hex characters>.',
  }),
  engineVersion: z.string().min(1).default(BOOK_TYPST_ENGINE_VERSION),
  irSchemaVersion: z.string().min(1).default(BOOK_IR_SCHEMA_VERSION),
  edition: z.enum(['public', 'private']).optional(),
  totalPeople: z.number().int().min(0),
  totalVolumes: z.number().int().min(1),
  epubTotalVolumes: z.number().int().min(1).optional(),
  publishedBy: z.string().min(1).default('github-actions'),
  artifacts: z.array(PublishArtifactItemSchema).min(1),
});

function decodeBase64ToBytes(encoded: string): Uint8Array {
  const cleaned = encoded.replaceAll(/\s+/g, '');
  const binary = atob(cleaned);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export interface BookBackendControlPlaneDeps {
  readonly pluginVersion: string;
  readonly loadArchiveBundle: (ctx: KinloomServerPluginContext) => Promise<ArchiveBundle>;
  readonly resolveBackend: (ctx: KinloomServerPluginContext) => Promise<BookPublishingBackend | null>;
  readonly resolveStateStore: (ctx: KinloomServerPluginContext) => BookPublishingStateStore;
  readonly resolveCiPublishToken: (ctx: KinloomServerPluginContext) => Promise<string | null>;
}

export interface ResolveCachedBookContentHashInput {
  readonly repository: Pick<KinloomServerPorts['repository'], 'getHeadRevisionId'>;
  readonly stateStore: BookPublishingStateStore;
  readonly loadArchiveBundle: () => Promise<ArchiveBundle>;
  readonly edition: 'public' | 'private';
  readonly engineVersion?: string | undefined;
  readonly irSchemaVersion?: string | undefined;
  readonly siteConfig?: BookContentHashSiteConfigSlice | undefined;
  readonly referenceYear?: number | undefined;
  readonly configHash?: string | undefined;
  readonly nowIso: string;
}

export interface ResolveCachedBookContentHashResult {
  readonly currentContentHash: string;
  readonly state: BookPublishingStateRecord | null;
  readonly cacheHit: boolean;
}

function parseReferenceYearFromIso(iso: string): number {
  const year = Number.parseInt(iso.slice(0, 4), 10);
  return Number.isInteger(year) && year >= 1900 ? year : 2026;
}

/**
 * Resolves the deterministic book content hash keyed by archive `headRevisionId`,
 * `edition` (`public` or `private`), `engineVersion`, `irSchemaVersion`, and
 * `configHash` (covering `siteConfig.book`, `privacy`, `branches`, `pronunciations`,
 * and `referenceYear`).
 *
 * Privacy-filter state: on a cache miss, `loadArchiveBundle` returns the raw
 * private-mode archive bundle, which is hashed with `edition` as an explicit
 * discriminator so public and private editions never share cache entries.
 */
export async function resolveCachedBookContentHash(
  input: ResolveCachedBookContentHashInput
): Promise<ResolveCachedBookContentHashResult> {
  const engineVersion = input.engineVersion ?? BOOK_TYPST_ENGINE_VERSION;
  const irSchemaVersion = input.irSchemaVersion ?? BOOK_IR_SCHEMA_VERSION;
  const effectiveReferenceYear =
    input.referenceYear ??
    input.siteConfig?.privacy?.referenceYear ??
    parseReferenceYearFromIso(input.nowIso);

  const [headRevisionId, state, configHash] = await Promise.all([
    (async (): Promise<number | null> => {
      try {
        const rev = await input.repository.getHeadRevisionId();
        return typeof rev === 'number' && Number.isFinite(rev) ? rev : null;
      } catch {
        return null;
      }
    })(),
    input.stateStore.getState(),
    input.configHash !== undefined
      ? Promise.resolve(input.configHash)
      : computeBookConfigHash({
          siteConfig: input.siteConfig,
          referenceYear: effectiveReferenceYear,
        }),
  ]);

  const cachedEntry = state?.cachedContentHashes[input.edition];
  if (
    headRevisionId !== null &&
    cachedEntry !== undefined &&
    cachedEntry.headRevisionId === headRevisionId &&
    cachedEntry.edition === input.edition &&
    cachedEntry.engineVersion === engineVersion &&
    cachedEntry.irSchemaVersion === irSchemaVersion &&
    cachedEntry.configHash === configHash &&
    cachedEntry.contentHash.length > 0
  ) {
    return {
      currentContentHash: cachedEntry.contentHash,
      state,
      cacheHit: true,
    };
  }

  const bundle = await input.loadArchiveBundle();
  const currentContentHash = await computeBookContentHash(bundle, {
    edition: input.edition,
    engineVersion,
    irSchemaVersion,
  });

  let nextState = state;
  if (headRevisionId !== null) {
    const nextEntry: BookContentHashCacheEntry = {
      headRevisionId,
      edition: input.edition,
      engineVersion,
      irSchemaVersion,
      configHash,
      contentHash: currentContentHash,
      computedAt: input.nowIso,
    };
    try {
      nextState = await input.stateStore.saveState({
        cachedContentHashes: {
          [input.edition]: nextEntry,
        },
        updatedAt: input.nowIso,
      });
    } catch {
      // Non-fatal: return the freshly computed hash even if cache persistence fails.
    }
  }

  return {
    currentContentHash,
    state: nextState,
    cacheHit: false,
  };
}

/**
 * Builds the backend control plane context by resolving the revision-and-config-cached
 * archive content hash and reading persisted published hash & synced plugin
 * version metadata from D1/SQL.
 */
export async function buildBookBackendContext(
  ctx: KinloomServerPluginContext,
  deps: Pick<BookBackendControlPlaneDeps, 'pluginVersion' | 'loadArchiveBundle' | 'resolveStateStore'>
): Promise<BookBackendContext> {
  const serverPorts = ctx.ports as KinloomServerPorts;
  const nowIso = serverPorts.clock.nowIso();
  const referenceYear = ctx.siteConfig.privacy.referenceYear ?? serverPorts.clock.currentYear();
  const stateStore = deps.resolveStateStore(ctx);
  const { currentContentHash, state } = await resolveCachedBookContentHash({
    repository: serverPorts.repository,
    stateStore,
    loadArchiveBundle: () => deps.loadArchiveBundle(ctx),
    edition: ctx.mode === 'private' ? 'private' : 'public',
    siteConfig: ctx.siteConfig,
    referenceYear,
    nowIso,
  });
  const siteOrigin = `${ctx.url.protocol}//${ctx.url.host}`;

  return {
    siteOrigin,
    currentContentHash,
    publishedContentHash: state?.publishedContentHash ?? null,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    publishedEngineVersion: state?.publishedEngineVersion ?? null,
    pluginVersion: deps.pluginVersion,
    syncedPluginVersion: state?.syncedPluginVersion ?? null,
    lastBuildAt: state?.lastBuildAt ?? null,
    lastBuildStatus: state?.lastBuildStatus ?? 'idle',
    nowIso,
  };
}

async function assertAdminOrCiToken(
  ctx: KinloomServerPluginContext,
  resolveCiPublishToken: (ctx: KinloomServerPluginContext) => Promise<string | null>
): Promise<void> {
  if (ctx.principal.kind === 'user' && ctx.principal.role === 'admin') {
    return;
  }
  const authHeader = ctx.request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const presented = match?.[1]?.trim() ?? '';
  const expected = (await resolveCiPublishToken(ctx))?.trim() ?? '';
  if (expected && presented && constantTimeEqual(presented, expected)) {
    return;
  }
  throw new KinloomHttpError(
    401,
    'BOOK_CI_AUTH_REQUIRED',
    'Valid admin session or Book CI Publish bearer token is required.'
  );
}

/**
 * Creates the routes for:
 * - External scheduler polling (`GET /build-check`), CI bundle fetch (`GET /bundle`), and authenticated R2 artifact upload (`POST /artifacts/publish`)
 * - Read-only member prebuilt manifest (`GET /prebuilt`) & direct download (`GET /prebuilt/download/:artifactId`)
 * - Admin-only live backend controls (trigger, schedule get/update, health, setup preflight, deployment sync)
 */
export function createBookBackendControlPlaneRoutes(
  deps: BookBackendControlPlaneDeps
): readonly KinloomServerPluginRoute[] {
  async function requireBackend(ctx: KinloomServerPluginContext): Promise<BookPublishingBackend> {
    const backend = await deps.resolveBackend(ctx);
    if (!backend) {
      throw new KinloomHttpError(
        503,
        'BOOK_BACKEND_NOT_CONFIGURED',
        'No book publishing backend plugin is registered on this Kinloom server.'
      );
    }
    return backend;
  }

  return [
    // 1. External scheduler poll endpoint (GitHub Actions / Cloudflare Container cron)
    {
      method: 'GET',
      pathPrefix: BOOK_PUBLISHING_BUILD_CHECK_ROUTE,
      minRole: 'public',
      async handle(ctx) {
        await assertAdminOrCiToken(ctx, deps.resolveCiPublishToken);
        const backend = await requireBackend(ctx);
        const backendCtx = await buildBookBackendContext(ctx, deps);
        const check = await backend.checkForChanges(backendCtx);
        const siteEdition = ctx.mode === 'private' ? 'private' : 'public';
        return jsonResponse({
          backendId: backend.id,
          backendKind: backend.kind,
          edition: siteEdition,
          ...check,
        });
      },
    },

    // 1b. Authenticated CI bundle read endpoint -> serves raw private-mode ArchiveBundle + siteConfig
    // exclusively to admin sessions or the Book CI Publish bearer token so `kinloom book publish`
    // can run `runBookPrivacyGate()` before Typst/EPUB compilation and match `currentContentHash`.
    {
      method: 'GET',
      pathPrefix: BOOK_PUBLISHING_BUNDLE_ROUTE,
      minRole: 'public',
      async handle(ctx) {
        await assertAdminOrCiToken(ctx, deps.resolveCiPublishToken);
        const bundle = await deps.loadArchiveBundle(ctx);
        const siteEdition = ctx.mode === 'private' ? 'private' : 'public';
        return jsonResponse(
          {
            edition: siteEdition,
            bundle,
            siteConfig: ctx.siteConfig,
          },
          200,
          {
            'cache-control': 'private, no-store',
            'x-robots-tag': 'noindex, nofollow',
          }
        );
      },
    },

    // 1c. Authenticated CI media endpoint -> serves non-living archival images to `kinloom book publish`
    // Privacy-filter state: pre-filtered unconditionally against raw repository state via
    // `isMediaBlobLinkedToLiving`; living-linked media ALWAYS fails closed with HTTP 404.
    {
      method: 'GET',
      pathPrefix: BOOK_PUBLISHING_CI_MEDIA_ROUTE,
      minRole: 'public',
      async handle(ctx) {
        await assertAdminOrCiToken(ctx, deps.resolveCiPublishToken);
        const cleanPath = ctx.url.pathname.replace(/\/+$/, '');
        if (!cleanPath.startsWith(`${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/`)) {
          return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Media object was not found.' } }, 404, {
            'x-kinloom-ci-media': '1',
            'cache-control': 'private, no-store',
          });
        }
        const rawKey = cleanPath.slice(BOOK_PUBLISHING_CI_MEDIA_ROUTE.length + 1);
        let storeKey: string;
        try {
          storeKey = rawKey
            .split('/')
            .map((seg) => decodeURIComponent(seg))
            .join('/');
        } catch {
          throw new KinloomHttpError(400, 'INVALID_MEDIA_KEY', 'Malformed media key.');
        }
        if (!isValidBookCiMediaStoreKey(storeKey)) {
          throw new KinloomHttpError(400, 'INVALID_MEDIA_KEY', 'Invalid book CI media key.');
        }

        const serverPorts = ctx.ports as KinloomServerPorts;
        const isLivingLinked = await isMediaBlobLinkedToLiving(serverPorts.repository, `/${storeKey}`);
        if (isLivingLinked) {
          return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Media object was not found.' } }, 404, {
            'x-kinloom-ci-media': '1',
            'cache-control': 'private, no-store',
          });
        }

        const stored = await serverPorts.mediaStore.get(storeKey);
        if (!stored) {
          return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Media object was not found.' } }, 404, {
            'x-kinloom-ci-media': '1',
            'cache-control': 'private, no-store',
          });
        }

        const mime =
          (stored.contentType || inferCiImageMimeFromPath(storeKey) || '')
            .split(';')[0]
            ?.trim()
            .toLowerCase() ?? '';
        if (!mime.startsWith('image/')) {
          if (
            stored.body !== null &&
            typeof stored.body === 'object' &&
            'cancel' in stored.body &&
            typeof stored.body.cancel === 'function'
          ) {
            await stored.body.cancel().catch(() => undefined);
          }
          return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Media object was not found.' } }, 404, {
            'x-kinloom-ci-media': '1',
            'cache-control': 'private, no-store',
          });
        }

        return new Response(stored.body, {
          status: 200,
          headers: {
            'content-type': mime,
            'cache-control': 'private, no-store',
            'content-security-policy': MEDIA_CONTENT_SECURITY_POLICY,
            'x-content-type-options': 'nosniff',
            'x-robots-tag': 'noindex, nofollow',
            'x-kinloom-ci-media': '1',
          },
        });
      },
    },

    // 2a. Direct single-artifact streaming binary PUT (O(1) Worker RAM, <= 45 MB)
    {
      method: 'PUT',
      pathPrefix: BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE,
      minRole: 'public',
      async handle(ctx) {
        await assertAdminOrCiToken(ctx, deps.resolveCiPublishToken);
        const { filename, r2Key } = parseRequiredArtifactQueryKey(ctx.url);
        const expectedType = expectedArtifactContentType(filename);
        const rawContentType = (ctx.request.headers.get('content-type') ?? '')
          .split(';')[0]
          ?.trim()
          .toLowerCase();
        if (rawContentType !== expectedType) {
          throw new KinloomHttpError(
            400,
            'INVALID_CONTENT_TYPE',
            `Artifact '${filename}' requires Content-Type '${expectedType}'.`
          );
        }
        const declaredLength = parseOptionalContentLength(
          ctx.request.headers.get('content-length'),
          MAX_SINGLE_ARTIFACT_UPLOAD_BYTES
        );
        const verifiedSha256 = parseOptionalSha256Header(ctx.request.headers.get('x-kinloom-sha256'));
        if (!ctx.request.body) {
          throw new KinloomHttpError(400, 'EMPTY_UPLOAD_BODY', 'Upload request body must not be empty.');
        }

        const serverPorts = ctx.ports as KinloomServerPorts;
        await serverPorts.mediaStore.put({
          key: r2Key,
          body: ctx.request.body,
          contentType: expectedType,
          ...(verifiedSha256 !== undefined ? { sha256: verifiedSha256 } : {}),
        });
        const head = await serverPorts.mediaStore.head(r2Key);
        if (!head.exists || !head.sizeBytes || head.sizeBytes <= 0) {
          if (serverPorts.mediaStore.delete) {
            await serverPorts.mediaStore.delete(r2Key).catch(() => undefined);
          }
          throw new KinloomHttpError(400, 'EMPTY_UPLOAD_BODY', 'Uploaded book artifact was empty.');
        }
        if (declaredLength !== undefined && head.sizeBytes !== declaredLength) {
          throw new KinloomHttpError(
            400,
            'UPLOAD_SIZE_MISMATCH',
            `Uploaded artifact size (${head.sizeBytes}) did not match Content-Length (${declaredLength}).`
          );
        }

        return jsonResponse(
          {
            ok: true,
            r2Key,
            byteLength: head.sizeBytes,
            ...(verifiedSha256 !== undefined ? { sha256: `sha256:${verifiedSha256}` } : {}),
          },
          201
        );
      },
    },

    // 2b. Chunked multipart upload start (for large PDFs / EPUBs > 25 MB)
    {
      method: 'POST',
      pathPrefix: BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE,
      minRole: 'public',
      async handle(ctx) {
        await assertAdminOrCiToken(ctx, deps.resolveCiPublishToken);
        let payload: z.infer<typeof MultipartStartPayloadSchema>;
        try {
          payload = MultipartStartPayloadSchema.parse(await ctx.request.json());
        } catch (err) {
          throw new KinloomHttpError(
            400,
            'INVALID_PUBLISH_PAYLOAD',
            err instanceof Error ? err.message : 'Invalid multipart start payload.'
          );
        }
        const r2Key = buildSafeBookArtifactKey(payload.contentHash, payload.filename);
        const serverPorts = ctx.ports as KinloomServerPorts;
        if (typeof serverPorts.mediaStore.createMultipartUpload !== 'function') {
          throw new KinloomHttpError(
            501,
            'MULTIPART_UNSUPPORTED',
            'Active media store does not support multipart uploads.'
          );
        }
        const shaHex = payload.sha256
          ? asSha256Hex(payload.sha256.slice('sha256:'.length).toLowerCase())
          : undefined;
        const handle = await serverPorts.mediaStore.createMultipartUpload(r2Key, {
          contentType: payload.contentType,
          ...(shaHex !== undefined ? { sha256: shaHex } : {}),
        });
        return jsonResponse({ ok: true, uploadId: handle.uploadId, r2Key: handle.key }, 201);
      },
    },

    // 2c. Chunked multipart part upload (streams <= 30 MB part directly into R2 in O(1) Worker RAM)
    {
      method: 'PUT',
      pathPrefix: BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE,
      minRole: 'public',
      async handle(ctx) {
        await assertAdminOrCiToken(ctx, deps.resolveCiPublishToken);
        const { r2Key } = parseRequiredArtifactQueryKey(ctx.url);
        const uploadId = ctx.url.searchParams.get('uploadId')?.trim() ?? '';
        const rawPartNum = ctx.url.searchParams.get('partNumber')?.trim() ?? '';
        const partNumber = /^\d+$/.test(rawPartNum) ? Number.parseInt(rawPartNum, 10) : 0;
        if (!uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
          throw new KinloomHttpError(
            400,
            'INVALID_MULTIPART_PART',
            'Valid uploadId and partNumber (1..10000) query parameters are required.'
          );
        }
        parseOptionalContentLength(ctx.request.headers.get('content-length'), MAX_MULTIPART_PART_BYTES);
        if (!ctx.request.body) {
          throw new KinloomHttpError(400, 'EMPTY_UPLOAD_BODY', 'Multipart part body must not be empty.');
        }
        const serverPorts = ctx.ports as KinloomServerPorts;
        if (typeof serverPorts.mediaStore.uploadMultipartPart !== 'function') {
          throw new KinloomHttpError(
            501,
            'MULTIPART_UNSUPPORTED',
            'Active media store does not support multipart uploads.'
          );
        }
        const uploaded = await serverPorts.mediaStore.uploadMultipartPart(
          r2Key,
          uploadId,
          partNumber,
          ctx.request.body
        );
        return jsonResponse({ ok: true, partNumber: uploaded.partNumber, etag: uploaded.etag }, 200);
      },
    },

    // 2d. Chunked multipart upload complete
    {
      method: 'POST',
      pathPrefix: BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE,
      minRole: 'public',
      async handle(ctx) {
        await assertAdminOrCiToken(ctx, deps.resolveCiPublishToken);
        let payload: z.infer<typeof MultipartCompletePayloadSchema>;
        try {
          payload = MultipartCompletePayloadSchema.parse(await ctx.request.json());
        } catch (err) {
          throw new KinloomHttpError(
            400,
            'INVALID_PUBLISH_PAYLOAD',
            err instanceof Error ? err.message : 'Invalid multipart complete payload.'
          );
        }
        const r2Key = buildSafeBookArtifactKey(payload.contentHash, payload.filename);
        const serverPorts = ctx.ports as KinloomServerPorts;
        if (typeof serverPorts.mediaStore.completeMultipartUpload !== 'function') {
          throw new KinloomHttpError(
            501,
            'MULTIPART_UNSUPPORTED',
            'Active media store does not support multipart uploads.'
          );
        }
        await serverPorts.mediaStore.completeMultipartUpload(r2Key, payload.uploadId, payload.parts);
        const head = await serverPorts.mediaStore.head(r2Key);
        if (!head.exists || !head.sizeBytes || head.sizeBytes <= 0) {
          throw new KinloomHttpError(
            500,
            'MULTIPART_COMPLETE_MISSING',
            'Completed multipart artifact was not found in storage.'
          );
        }
        return jsonResponse({ ok: true, r2Key, byteLength: head.sizeBytes }, 200);
      },
    },

    // 2e. Chunked multipart upload abort
    {
      method: 'POST',
      pathPrefix: BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE,
      minRole: 'public',
      async handle(ctx) {
        await assertAdminOrCiToken(ctx, deps.resolveCiPublishToken);
        let payload: z.infer<typeof MultipartAbortPayloadSchema>;
        try {
          payload = MultipartAbortPayloadSchema.parse(await ctx.request.json());
        } catch (err) {
          throw new KinloomHttpError(
            400,
            'INVALID_PUBLISH_PAYLOAD',
            err instanceof Error ? err.message : 'Invalid multipart abort payload.'
          );
        }
        const r2Key = buildSafeBookArtifactKey(payload.contentHash, payload.filename);
        const serverPorts = ctx.ports as KinloomServerPorts;
        if (typeof serverPorts.mediaStore.abortMultipartUpload !== 'function') {
          throw new KinloomHttpError(
            501,
            'MULTIPART_UNSUPPORTED',
            'Active media store does not support multipart uploads.'
          );
        }
        await serverPorts.mediaStore.abortMultipartUpload(r2Key, payload.uploadId);
        return jsonResponse({ ok: true, aborted: true, r2Key }, 200);
      },
    },

    // 2. Authenticated CI artifact publish endpoint -> finalizes pre-uploaded or inline artifacts & updates published hash
    {
      method: 'POST',
      pathPrefix: BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE,
      minRole: 'public',
      async handle(ctx) {
        await assertAdminOrCiToken(ctx, deps.resolveCiPublishToken);
        const backend = await requireBackend(ctx);
        const serverPorts = ctx.ports as KinloomServerPorts;
        let payload: z.infer<typeof PublishArtifactsPayloadSchema>;
        try {
          const rawBody: unknown = await ctx.request.json();
          payload = PublishArtifactsPayloadSchema.parse(rawBody);
        } catch (err) {
          throw new KinloomHttpError(
            400,
            'INVALID_PUBLISH_PAYLOAD',
            err instanceof Error ? err.message : 'Invalid book artifact publish payload.'
          );
        }

        const siteEdition = ctx.mode === 'private' ? 'private' : 'public';
        if (payload.edition === 'private' && siteEdition !== 'private') {
          throw new KinloomHttpError(
            403,
            'BOOK_EDITION_FORBIDDEN',
            'Private-edition book artifacts cannot be published to a public archive site.'
          );
        }

        const nowIso = serverPorts.clock.nowIso();

        const storedEntrySlots: Array<BookPublishedArtifactEntry | undefined> = new Array(
          payload.artifacts.length
        );
        await runWithConcurrency(payload.artifacts, BOOK_PUBLISH_R2_CONCURRENCY, async (item, index) => {
          const r2Key = buildSafeBookArtifactKey(payload.contentHash, item.filename);
          let byteLength: number;
          let sha256Label: string;

          if (item.preuploaded === true) {
            const head = await serverPorts.mediaStore.head(r2Key);
            if (!head.exists || !head.sizeBytes || head.sizeBytes <= 0) {
              throw new KinloomHttpError(
                400,
                'PREUPLOADED_ARTIFACT_MISSING',
                `Pre-uploaded book artifact '${r2Key}' was not found or is empty in storage.`
              );
            }
            if (head.sizeBytes !== item.byteLength) {
              throw new KinloomHttpError(
                400,
                'PREUPLOADED_ARTIFACT_SIZE_MISMATCH',
                `Pre-uploaded book artifact '${r2Key}' size (${head.sizeBytes}) did not match manifest byteLength (${item.byteLength}).`
              );
            }
            byteLength = head.sizeBytes;
            sha256Label = item.sha256.toLowerCase();
          } else {
            const bytes = decodeBase64ToBytes(item.contentBase64);
            const digestHex = toHex(await sha256Bytes(bytes));
            const arrayBuffer = bytes.slice().buffer;
            await serverPorts.mediaStore.put({
              key: r2Key,
              body: arrayBuffer,
              contentType: item.contentType,
              sha256: asSha256Hex(digestHex),
            });
            byteLength = bytes.byteLength;
            sha256Label = `sha256:${digestHex}`;
          }

          storedEntrySlots[index] = {
            artifactId: item.artifactId,
            format: item.format,
            kind: item.kind,
            volumeNumber: item.volumeNumber,
            totalVolumes: item.totalVolumes,
            volumeTitle: item.volumeTitle,
            filename: item.filename,
            contentType: item.contentType,
            pageCount: item.pageCount,
            ...(item.coverPreviewUrl ? { coverPreviewUrl: item.coverPreviewUrl } : {}),
            ...(item.chapterSummaries && item.chapterSummaries.length > 0
              ? { chapterSummaries: item.chapterSummaries }
              : {}),
            ...(item.epubVolumeCount !== undefined ? { epubVolumeCount: item.epubVolumeCount } : {}),
            ...(item.kindleCompatible !== undefined ? { kindleCompatible: item.kindleCompatible } : {}),
            byteLength,
            sha256: sha256Label,
            r2Key,
          };
        });

        const storedEntries: BookPublishedArtifactEntry[] = [];
        for (const entry of storedEntrySlots) {
          if (entry !== undefined) {
            storedEntries.push(entry);
          }
        }

        const epubEntries = storedEntries.filter((e) => e.format === 'epub');
        const epubBundleEntry = storedEntries.find((e) => e.format === 'epub-bundle');
        const derivedEpubTotalVolumes =
          payload.epubTotalVolumes ??
          epubBundleEntry?.epubVolumeCount ??
          (epubEntries.length > 0
            ? Math.max(...epubEntries.map((e) => e.totalVolumes), epubEntries.length)
            : undefined);

        const manifest: BookPublishedManifest = {
          contentHash: payload.contentHash,
          engineVersion: payload.engineVersion,
          irSchemaVersion: payload.irSchemaVersion,
          edition: payload.edition ?? siteEdition,
          publishedAt: nowIso,
          publishedBy: payload.publishedBy,
          backendKind: backend.kind,
          totalPeople: payload.totalPeople,
          totalVolumes: payload.totalVolumes,
          ...(derivedEpubTotalVolumes !== undefined ? { epubTotalVolumes: derivedEpubTotalVolumes } : {}),
          artifacts: storedEntries,
        };

        await deps.resolveStateStore(ctx).saveState({
          publishedContentHash: payload.contentHash,
          publishedEngineVersion: payload.engineVersion,
          lastBuildStatus: 'succeeded',
          lastBuildAt: nowIso,
          manifest,
          updatedAt: nowIso,
        });

        return jsonResponse({ ok: true, manifest }, 201);
      },
    },

    // 3. Read-only member prebuilt manifest & R2 download (users download prebuilt books; cannot trigger builds)
    {
      method: 'GET',
      pathPrefix: BOOK_PUBLISHING_PREBUILT_ROUTE,
      minRole: 'public',
      async handle(ctx) {
        if (ctx.mode === 'private' && ctx.principal.kind === 'anonymous') {
          throw new KinloomHttpError(401, 'AUTH_REQUIRED', 'Sign in to access family book downloads.');
        }
        const cleanPath = ctx.url.pathname.replace(/\/+$/, '');
        if (cleanPath.startsWith(`${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/`)) {
          const artifactId = decodeURIComponent(
            cleanPath.slice(BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE.length + 1)
          );
          const rawVolumeParam = ctx.url.searchParams.get('volume')?.trim();
          let requestedVolume: number | undefined;
          if (rawVolumeParam !== undefined && rawVolumeParam.length > 0) {
            if (!/^\d+$/.test(rawVolumeParam)) {
              throw new KinloomHttpError(
                400,
                'INVALID_VOLUME_NUMBER',
                'volume query parameter must be a positive integer.'
              );
            }
            const parsedVol = Number.parseInt(rawVolumeParam, 10);
            if (!Number.isSafeInteger(parsedVol) || parsedVol < 1) {
              throw new KinloomHttpError(
                400,
                'INVALID_VOLUME_NUMBER',
                'volume query parameter must be a positive integer.'
              );
            }
            requestedVolume = parsedVol;
          }
          const state = await deps.resolveStateStore(ctx).getState();
          if (!isManifestAllowedForSiteMode(state?.manifest ?? null, ctx.mode)) {
            throw new KinloomHttpError(
              404,
              'PREBUILT_ARTIFACT_NOT_FOUND',
              'Requested book edition was not found.'
            );
          }
          const artifacts = state?.manifest?.artifacts ?? [];
          let entry = artifacts.find((a) => a.artifactId === artifactId);
          if (requestedVolume !== undefined) {
            if (!entry && (artifactId === 'epub' || artifactId === 'epub-complete')) {
              entry = artifacts.find((a) => a.format === 'epub' && a.volumeNumber === requestedVolume);
            } else if (entry && entry.format === 'epub' && entry.volumeNumber !== requestedVolume) {
              entry = artifacts.find((a) => a.format === 'epub' && a.volumeNumber === requestedVolume);
            }
          } else if (!entry && artifactId === 'epub') {
            entry = artifacts.find((a) => a.format === 'epub' && a.volumeNumber === 1);
          } else if (!entry && artifactId === 'epub-bundle') {
            entry = artifacts.find((a) => a.format === 'epub-bundle' || a.kind === 'epub-bundle');
          }
          if (!entry) {
            throw new KinloomHttpError(
              404,
              'PREBUILT_ARTIFACT_NOT_FOUND',
              'Requested book edition was not found.'
            );
          }
          const serverPorts = ctx.ports as KinloomServerPorts;
          const stored = await serverPorts.mediaStore.get(entry.r2Key);
          if (!stored) {
            throw new KinloomHttpError(
              404,
              'PREBUILT_ARTIFACT_MISSING',
              'Book file is no longer in storage.'
            );
          }
          const expectedExt = expectedDownloadExtensionForEntry(entry);
          const isZipBundle = expectedExt === '.zip';
          const isEpub = expectedExt === '.epub';
          const isAttachment = isEpub || isZipBundle;
          const safeFilename = sanitizeDownloadFilename(entry.filename, expectedExt);
          return new Response(stored.body, {
            status: 200,
            headers: {
              'content-type': isZipBundle
                ? 'application/zip'
                : isEpub
                  ? 'application/epub+zip'
                  : 'application/pdf',
              'content-length': String(stored.sizeBytes),
              'content-disposition': `${isAttachment ? 'attachment' : 'inline'}; filename="${safeFilename}"`,
              'content-security-policy': isAttachment
                ? MEDIA_CONTENT_SECURITY_POLICY
                : PDF_MEDIA_CONTENT_SECURITY_POLICY,
              'x-content-type-options': 'nosniff',
              'cache-control': 'private, max-age=300',
              'x-robots-tag': 'noindex, nofollow',
            },
          });
        }
        const backendCtx = await buildBookBackendContext(ctx, deps);
        const state = await deps.resolveStateStore(ctx).getState();
        const manifestAllowed = isManifestAllowedForSiteMode(state?.manifest ?? null, ctx.mode);
        const publishedContentHash = manifestAllowed ? backendCtx.publishedContentHash : null;
        return jsonResponse({
          edition: ctx.mode === 'private' ? 'private' : 'public',
          currentContentHash: backendCtx.currentContentHash,
          publishedContentHash,
          isUpToDate:
            manifestAllowed &&
            publishedContentHash !== null &&
            publishedContentHash === backendCtx.currentContentHash,
          lastBuildAt: state?.lastBuildAt ?? null,
          lastBuildStatus: state?.lastBuildStatus ?? 'idle',
          manifest: manifestAllowed ? (state?.manifest ?? null) : null,
        });
      },
    },

    // 4. Admin-only manual trigger
    {
      method: 'POST',
      pathPrefix: BOOK_PUBLISHING_BACKEND_TRIGGER_ROUTE,
      minRole: 'admin',
      async handle(ctx) {
        const backend = await requireBackend(ctx);
        const backendCtx = await buildBookBackendContext(ctx, deps);
        let parsed: BookBackendTriggerRequest = { force: false };
        try {
          const raw = await ctx.request.text();
          if (raw.trim().length > 0) {
            parsed = BookBackendTriggerRequestSchema.parse(JSON.parse(raw));
          }
        } catch (err) {
          throw new KinloomHttpError(
            400,
            'INVALID_TRIGGER_REQUEST',
            err instanceof Error ? err.message : 'Invalid trigger request payload.'
          );
        }

        const triggeredBy = ctx.principal.kind === 'user' ? ctx.principal.email : 'admin';
        const result = await backend.triggerBuild(backendCtx, {
          ...parsed,
          triggeredBy,
        });

        await deps.resolveStateStore(ctx).saveState({
          lastBuildStatus: result.status,
          updatedAt: backendCtx.nowIso,
        });

        return jsonResponse(result, result.accepted ? 202 : 200);
      },
    },

    // 5. Admin-only inspect schedule
    {
      method: 'GET',
      pathPrefix: BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE,
      minRole: 'admin',
      async handle(ctx) {
        const backend = await requireBackend(ctx);
        const backendCtx = await buildBookBackendContext(ctx, deps);
        const schedule = await backend.getSchedule(backendCtx);
        return jsonResponse({ backendId: backend.id, backendKind: backend.kind, schedule });
      },
    },

    // 6. Admin-only update schedule
    {
      method: 'PUT',
      pathPrefix: BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE,
      minRole: 'admin',
      async handle(ctx) {
        const backend = await requireBackend(ctx);
        if (!backend.capabilities.supportsSchedule) {
          throw new KinloomHttpError(
            409,
            'SCHEDULE_UNSUPPORTED',
            `${backend.displayName} does not support live schedule updates.`
          );
        }
        const backendCtx = await buildBookBackendContext(ctx, deps);
        let update: BookBackendScheduleUpdate;
        try {
          update = BookBackendScheduleUpdateSchema.parse(await ctx.request.json());
        } catch (err) {
          throw new KinloomHttpError(
            400,
            'INVALID_SCHEDULE_UPDATE',
            err instanceof Error ? err.message : 'Invalid schedule update.'
          );
        }
        const schedule = await backend.updateSchedule(backendCtx, update);
        return jsonResponse({ backendId: backend.id, backendKind: backend.kind, schedule });
      },
    },

    // 7. Admin-only health check
    {
      method: 'GET',
      pathPrefix: BOOK_PUBLISHING_BACKEND_HEALTH_ROUTE,
      minRole: 'admin',
      async handle(ctx) {
        const backend = await requireBackend(ctx);
        const backendCtx = await buildBookBackendContext(ctx, deps);
        const health = await backend.getHealth(backendCtx);
        return jsonResponse(health);
      },
    },

    // 8. Admin-only setup preflight inspection
    {
      method: 'GET',
      pathPrefix: BOOK_PUBLISHING_BACKEND_SETUP_ROUTE,
      minRole: 'admin',
      async handle(ctx) {
        const backend = await requireBackend(ctx);
        const backendCtx = await buildBookBackendContext(ctx, deps);
        const setup = await backend.inspectSetup(backendCtx);
        return jsonResponse(setup);
      },
    },

    // 9. Admin-only deployment sync (updates GitHub Actions YAML / Container on npm plugin update)
    {
      method: 'POST',
      pathPrefix: BOOK_PUBLISHING_BACKEND_SYNC_ROUTE,
      minRole: 'admin',
      async handle(ctx) {
        const backend = await requireBackend(ctx);
        const backendCtx = await buildBookBackendContext(ctx, deps);
        let request: BookBackendSyncDeploymentRequest = {
          targetVersion: deps.pluginVersion,
          preserveSchedule: true,
          dryRun: false,
        };
        try {
          const raw = await ctx.request.text();
          if (raw.trim().length > 0) {
            request = BookBackendSyncDeploymentRequestSchema.parse({
              targetVersion: deps.pluginVersion,
              ...JSON.parse(raw),
            });
          }
        } catch (err) {
          throw new KinloomHttpError(
            400,
            'INVALID_SYNC_REQUEST',
            err instanceof Error ? err.message : 'Invalid deployment sync request.'
          );
        }

        const result = await backend.syncDeployment(backendCtx, request);
        if (!request.dryRun) {
          await deps.resolveStateStore(ctx).saveState({
            syncedPluginVersion: result.targetVersion,
            updatedAt: backendCtx.nowIso,
          });
        }
        return jsonResponse(result);
      },
    },
  ];
}
