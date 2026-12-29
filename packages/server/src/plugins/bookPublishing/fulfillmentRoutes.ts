import type { KinloomServerPluginRoute } from '@kinloom/core';
import { randomBase64Url } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import { jsonResponse } from '../../http/httpPrimitives.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import { loadArchiveBundleForBook } from './archiveReadiness.js';
import { deleteArtifactObjects, storeSignedArtifact } from './artifactCache.js';
import {
  CreatePrintJobRequestSchema,
  EstimateBookRequestSchema,
  parseJsonRouteRequest,
} from './httpRouteSchemas.js';
import { prepareAndCompileAdminBook } from './pdfRenderPipeline.js';
import { loadEffectiveConfigAndSecrets } from './pluginSettings.js';
import type { BookPublishingRuntimeContext } from './runtimeContext.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_ROUTE,
  BOOK_PUBLISHING_ESTIMATE_ROUTE,
  BOOK_PUBLISHING_JOBS_ROUTE,
  type BookPhysicalSpec,
  type BookPrintJobRecord,
} from './types.js';

export function createFulfillmentRoutes(runtime: BookPublishingRuntimeContext): KinloomServerPluginRoute[] {
  return [
    {
      method: 'POST',
      pathPrefix: BOOK_PUBLISHING_ESTIMATE_ROUTE,
      minRole: 'admin',
      async handle(ctx): Promise<Response> {
        const requestData = await parseJsonRouteRequest(ctx, {
          expectedPath: BOOK_PUBLISHING_ESTIMATE_ROUTE,
          schema: EstimateBookRequestSchema,
          invalidMessage: 'Invalid cost estimate request.',
        });

        const serverPorts = ctx.ports as KinloomServerPorts;
        const state = await loadEffectiveConfigAndSecrets(runtime, serverPorts);
        const provider = runtime.resolvePublisherProvider(state);
        const spec: BookPhysicalSpec = {
          trimPreset: requestData.trimPreset ?? state.config.defaultTrimPreset,
          binding: requestData.binding ?? state.config.defaultBinding,
          paperStock: requestData.paperStock ?? state.config.defaultPaperStock,
          interiorPageCount:
            requestData.interiorPageCount % 2 === 0
              ? requestData.interiorPageCount
              : requestData.interiorPageCount + 1,
        };

        const [coverDimensions, quote] = await Promise.all([
          provider.getCoverDimensions(spec),
          provider.estimateCost({
            spec,
            quantity: requestData.quantity,
            shippingAddress: requestData.shippingAddress,
            shippingLevel: requestData.shippingLevel ?? state.config.defaultShippingLevel,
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
        const requestData = await parseJsonRouteRequest(ctx, {
          expectedPath: BOOK_PUBLISHING_JOBS_ROUTE,
          schema: CreatePrintJobRequestSchema,
          invalidMessage: 'Invalid print job request.',
        });

        const serverPorts = ctx.ports as KinloomServerPorts;
        const state = await loadEffectiveConfigAndSecrets(runtime, serverPorts);
        const provider = runtime.resolvePublisherProvider(state);

        if (!provider.sandbox && requestData.confirmProduction !== true) {
          throw new KinloomHttpError(
            422,
            'PRODUCTION_CONFIRMATION_REQUIRED',
            'Live production print orders require explicit confirmProduction=true.'
          );
        }

        const contactEmail =
          requestData.contactEmail ??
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
        const compiled = await prepareAndCompileAdminBook({
          runtime,
          ctx,
          ports: serverPorts,
          rawBundle,
          nowIso,
          nowMs,
          options: {
            title: requestData.title,
            subtitle: requestData.subtitle,
            dedication: requestData.dedication,
            trimPreset: requestData.trimPreset ?? state.config.defaultTrimPreset,
            binding: requestData.binding ?? state.config.defaultBinding,
            paperStock: requestData.paperStock ?? state.config.defaultPaperStock,
            edition: requestData.edition ?? 'public',
            includeLiving: requestData.includeLiving,
            allowLivingPortraits: requestData.allowLivingPortraits,
            acknowledgeReviewFlags: requestData.acknowledgeReviewFlags,
            branchId: requestData.branchId,
            rootPersonId: requestData.rootPersonId,
            proofMarks: false,
          },
        });

        const authoritativeCover = await provider.getCoverDimensions(compiled.report.spec);
        const activePdfRenderer = runtime.requirePdfRenderer({
          ...state,
          browserBinding: serverPorts.browserBinding,
        });
        const [interiorPdf, coverPdf] = await Promise.all([
          activePdfRenderer.renderInterior(compiled),
          activePdfRenderer.renderCover(compiled, authoritativeCover),
        ]);

        const externalId = `kinloom-book-${randomBase64Url(8)}`;
        const [interiorArtifact, coverArtifact] = await Promise.all([
          storeSignedArtifact(runtime, {
            ctx,
            ports: serverPorts,
            bytes: interiorPdf,
            fileName: `${externalId}-interior.pdf`,
            nowMs,
          }),
          storeSignedArtifact(runtime, {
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
          throw new KinloomHttpError(422, 'BOOK_PREFLIGHT_FAILED', 'Publisher preflight validation failed.', {
            interior: validation.interior,
            cover: validation.cover,
          });
        }

        const job = await provider.createPrintJob({
          externalId,
          title: compiled.report.title,
          contactEmail,
          spec: compiled.report.spec,
          quantity: requestData.quantity,
          interiorPdfUrl,
          coverPdfUrl,
          shippingAddress: requestData.shippingAddress,
          shippingLevel: requestData.shippingLevel ?? state.config.defaultShippingLevel,
        });

        const jobsStore = runtime.resolveJobsStore(ctx);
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
        const jobsStore = runtime.resolveJobsStore(ctx);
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
        const [state, existingRow] = await Promise.all([
          loadEffectiveConfigAndSecrets(runtime, serverPorts),
          jobsStore.getJob(jobId),
        ]);
        const provider = runtime.resolvePublisherProvider(state);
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
  ];
}
