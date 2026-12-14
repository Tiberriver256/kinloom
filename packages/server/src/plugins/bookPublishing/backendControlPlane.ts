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
import type {
  BookContentHashCacheEntry,
  BookPublishingStateRecord,
  BookPublishingStateStore,
} from './stateStore.js';
import { BOOK_PUBLISHING_ROUTE_PREFIX } from './types.js';

export const BOOK_PUBLISHING_BUILD_CHECK_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/build-check`;
export const BOOK_PUBLISHING_BUNDLE_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/bundle`;
export const BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/artifacts/publish`;
export const BOOK_PUBLISHING_PREBUILT_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/prebuilt`;
export const BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/prebuilt/download`;
export const BOOK_PUBLISHING_BACKEND_TRIGGER_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/backend/trigger`;
export const BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/backend/schedule`;
export const BOOK_PUBLISHING_BACKEND_HEALTH_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/backend/health`;
export const BOOK_PUBLISHING_BACKEND_SETUP_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/backend/setup`;
export const BOOK_PUBLISHING_BACKEND_SYNC_ROUTE = `${BOOK_PUBLISHING_ROUTE_PREFIX}/backend/sync`;

const PUBLISH_CONTENT_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/i;
const PUBLISH_ARTIFACT_FILENAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(pdf|epub)$/;
const SHORT_HEX_HASH_PATTERN = /^[0-9a-f]{16}$/;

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

function sanitizeDownloadFilename(rawFilename: string, isEpub: boolean): string {
  const expectedExtension = isEpub ? '.epub' : '.pdf';
  if (isValidArtifactFilename(rawFilename) && rawFilename.endsWith(expectedExtension)) {
    return rawFilename;
  }
  const basename = rawFilename.split(/[/\\]/).at(-1) ?? '';
  const withoutExtension = basename.replace(/\.(?:pdf|epub)$/i, '');
  const cleaned = withoutExtension
    .replaceAll(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
    .slice(0, 100);
  const safeStem = cleaned.length > 0 ? cleaned : 'book';
  return `${safeStem}${expectedExtension}`;
}

const PublishArtifactItemSchema = z
  .object({
    artifactId: z.string().min(1),
    format: z.enum(['portrait-pdf', 'landscape-pdf', 'epub']),
    kind: z.enum(['interior', 'cover', 'epub']),
    volumeNumber: z.number().int().min(1),
    totalVolumes: z.number().int().min(1),
    volumeTitle: z.string().min(1),
    filename: z.string().refine(isValidArtifactFilename, {
      message: 'Artifact filename must be a safe basename ending in .pdf or .epub.',
    }),
    contentType: z.enum(['application/pdf', 'application/epub+zip']),
    pageCount: z.number().int().min(0).optional(),
    coverPreviewUrl: z
      .string()
      .min(1)
      .refine((value) => isSafeSameOriginRelativePath(value), {
        message: 'coverPreviewUrl must be a safe same-origin relative path.',
      })
      .optional(),
    chapterSummaries: z.array(BookPublishedChapterOutlineEntrySchema).optional(),
    contentBase64: z.string().min(1),
  })
  .superRefine((item, ctx) => {
    const isEpubFormat = item.format === 'epub';
    const expectedExtension = isEpubFormat ? '.epub' : '.pdf';
    const expectedContentType = isEpubFormat ? 'application/epub+zip' : 'application/pdf';

    if (!item.filename.endsWith(expectedExtension)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['filename'],
        message: `Artifact format '${item.format}' requires a filename ending in '${expectedExtension}'.`,
      });
    }
    if (item.contentType !== expectedContentType) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['contentType'],
        message: `Artifact format '${item.format}' requires contentType '${expectedContentType}'.`,
      });
    }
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

    // 2. Authenticated CI artifact publish endpoint -> stores compiled PDFs/EPUBs in R2 & updates published hash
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

        const storedEntries: BookPublishedArtifactEntry[] = [];
        for (const item of payload.artifacts) {
          const bytes = decodeBase64ToBytes(item.contentBase64);
          const digestHex = toHex(await sha256Bytes(bytes));
          const r2Key = buildSafeBookArtifactKey(payload.contentHash, item.filename);
          const arrayBuffer = bytes.slice().buffer;
          await serverPorts.mediaStore.put({
            key: r2Key,
            body: arrayBuffer,
            contentType: item.contentType,
            sha256: asSha256Hex(digestHex),
          });
          storedEntries.push({
            artifactId: item.artifactId,
            format: item.format,
            kind: item.kind,
            volumeNumber: item.volumeNumber,
            totalVolumes: item.totalVolumes,
            volumeTitle: item.volumeTitle,
            filename: item.filename,
            contentType: item.contentType,
            byteLength: bytes.byteLength,
            pageCount: item.pageCount,
            ...(item.coverPreviewUrl ? { coverPreviewUrl: item.coverPreviewUrl } : {}),
            ...(item.chapterSummaries && item.chapterSummaries.length > 0
              ? { chapterSummaries: item.chapterSummaries }
              : {}),
            sha256: `sha256:${digestHex}`,
            r2Key,
          });
        }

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
          const state = await deps.resolveStateStore(ctx).getState();
          const entry = state?.manifest?.artifacts.find((a) => a.artifactId === artifactId);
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
          const isEpub = entry.format === 'epub';
          const safeFilename = sanitizeDownloadFilename(entry.filename, isEpub);
          return new Response(stored.body, {
            status: 200,
            headers: {
              'content-type': isEpub ? 'application/epub+zip' : 'application/pdf',
              'content-disposition': `${isEpub ? 'attachment' : 'inline'}; filename="${safeFilename}"`,
              'content-security-policy': isEpub
                ? MEDIA_CONTENT_SECURITY_POLICY
                : PDF_MEDIA_CONTENT_SECURITY_POLICY,
              'cache-control': 'private, max-age=300',
              'x-robots-tag': 'noindex, nofollow',
            },
          });
        }
        const backendCtx = await buildBookBackendContext(ctx, deps);
        const state = await deps.resolveStateStore(ctx).getState();
        return jsonResponse({
          edition: ctx.mode === 'private' ? 'private' : 'public',
          currentContentHash: backendCtx.currentContentHash,
          publishedContentHash: backendCtx.publishedContentHash,
          isUpToDate:
            backendCtx.publishedContentHash !== null &&
            backendCtx.publishedContentHash === backendCtx.currentContentHash,
          lastBuildAt: state?.lastBuildAt ?? null,
          lastBuildStatus: state?.lastBuildStatus ?? 'idle',
          manifest: state?.manifest ?? null,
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
