import type { KinloomServerPluginRoute } from '@kinloom/core';
import { KinloomHttpError } from '../../errors.js';
import { jsonResponse } from '../../http/httpPrimitives.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import {
  MEDIA_CONTENT_SECURITY_POLICY,
  PDF_MEDIA_CONTENT_SECURITY_POLICY,
} from '../../http/securityHeaders.js';
import { isMediaBlobLinkedToLiving } from '../../services/mediaService.js';
import {
  artifactMediaKey,
  deleteArtifactObjects,
  isEpubArtifactId,
  isZipArtifactId,
  verifyArtifactToken,
} from './artifactCache.js';
import { computeCoverDimensionsOffline, resolveLuluPodPackageId } from './geometry.js';
import { LuluWebhookPayloadSchema } from './httpRouteSchemas.js';
import { inferImageMimeFromPath, isValidBookMediaStoreKey, verifyBookMediaToken } from './mediaHydration.js';
import { loadEffectiveConfigAndSecrets, resolveActivePublisherLabel } from './pluginSettings.js';
import { createMockBookPublisherAdapter, mapLuluStatusToBookPrintJobStatus } from './publishers.js';
import { BOOK_PUBLISHING_MEDIA_ROUTE, type BookPublishingRuntimeContext } from './runtimeContext.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_ROUTE,
  BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE,
  type BookPhysicalSpec,
} from './types.js';

export function createMediaArtifactAndWebhookRoutes(
  runtime: BookPublishingRuntimeContext
): KinloomServerPluginRoute[] {
  return [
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
        const verified = await verifyBookMediaToken(runtime, ctx, token, nowMs);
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
        const verified = await verifyArtifactToken(runtime, ctx, serverPorts, token, nowMs);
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
        const isZip = verified.fileName.endsWith('.zip') || isZipArtifactId(verified.artifactId);
        const isEpub =
          !isZip && (verified.fileName.endsWith('.epub') || isEpubArtifactId(verified.artifactId));
        const forceDownload = ctx.url.searchParams.get('download') === '1';
        const isAttachment = isEpub || isZip || forceDownload;
        return new Response(stored.body, {
          status: 200,
          headers: {
            'content-type': isZip ? 'application/zip' : isEpub ? 'application/epub+zip' : 'application/pdf',
            'content-disposition': `${isAttachment ? 'attachment' : 'inline'}; filename="${verified.fileName}"`,
            ...(isZip
              ? {
                  'content-security-policy': MEDIA_CONTENT_SECURITY_POLICY,
                  'x-content-type-options': 'nosniff',
                }
              : isAttachment
                ? {}
                : { 'content-security-policy': PDF_MEDIA_CONTENT_SECURITY_POLICY }),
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
        const state = await loadEffectiveConfigAndSecrets(runtime, serverPorts);

        const verifier =
          state.config.publisherProvider === 'lulu' &&
          state.secrets.luluClientId &&
          state.secrets.luluClientSecret
            ? runtime.resolvePublisherProvider(state)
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

        const jobsStore = runtime.resolveJobsStore(ctx);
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
  ];
}
