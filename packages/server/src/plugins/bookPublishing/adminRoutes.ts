import type { KinloomServerPluginRoute } from '@kinloom/core';
import { base64UrlEncodeBytes } from '../../crypto.js';
import { jsonResponse } from '../../http/httpPrimitives.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import { computeLightweightAdminReadiness, loadArchiveBundleForBook } from './archiveReadiness.js';
import {
  artifactMediaKey,
  BOOK_RENDER_CACHE_LATEST_KEY,
  cacheManifestKey,
  computeBookContentHash,
  computeLegacyBookContentHashV1,
  inferDownloadFormatFromTrimPreset,
  isV2ContentHashManifest,
  loadCachedRenderManifest,
  memberFormatCacheKey,
  normalizeBookRenderSpec,
  saveCachedRenderManifest,
  signCachedPdfArtifacts,
} from './artifactCache.js';
import { assertExactRoutePath, CompileBookRequestSchema, parseJsonRouteRequest } from './httpRouteSchemas.js';
import { prepareAndCompileAdminBook, renderStoreAndCacheBookPdfs } from './pdfRenderPipeline.js';
import { loadEffectiveConfigAndSecrets, resolveActivePublisherLabel } from './pluginSettings.js';
import { type BookPublishingRuntimeContext, parseReferenceYear } from './runtimeContext.js';
import {
  BOOK_PUBLISHING_COMPILE_ROUTE,
  BOOK_PUBLISHING_PLUGIN_ID,
  BOOK_PUBLISHING_STATUS_ROUTE,
} from './types.js';

export function createAdminBookPublishingRoutes(
  runtime: BookPublishingRuntimeContext
): KinloomServerPluginRoute[] {
  return [
    {
      method: 'GET',
      pathPrefix: BOOK_PUBLISHING_STATUS_ROUTE,
      minRole: 'admin',
      async handle(ctx): Promise<Response> {
        assertExactRoutePath(ctx, 'GET', BOOK_PUBLISHING_STATUS_ROUTE);
        const serverPorts = ctx.ports as KinloomServerPorts;
        const jobsStore = runtime.resolveJobsStore(ctx);
        const [{ config, secrets }, bundle, jobs, latestCached] = await Promise.all([
          loadEffectiveConfigAndSecrets(runtime, serverPorts),
          loadArchiveBundleForBook(serverPorts, ctx.siteConfig),
          jobsStore.listJobs(),
          loadCachedRenderManifest(serverPorts, BOOK_RENDER_CACHE_LATEST_KEY),
        ]);
        const nowIso = serverPorts.clock.nowIso();

        const activePdfRenderer = runtime.resolvePdfRenderer({
          config,
          secrets,
          browserBinding: serverPorts.browserBinding,
        });
        const rendererKind = activePdfRenderer?.adapterKind ?? 'unconfigured';
        const nowMs = Date.parse(nowIso) || Date.now();

        const effectiveSpec = latestCached ? latestCached.spec : normalizeBookRenderSpec({}, config);
        const currentContentHash = await computeBookContentHash({
          bundle,
          siteConfig: ctx.siteConfig,
          spec: effectiveSpec,
          rendererKind,
        });
        let contentChanged = true;
        if (latestCached) {
          const expectedHash = isV2ContentHashManifest(latestCached)
            ? currentContentHash
            : await computeLegacyBookContentHashV1({
                bundle,
                siteConfig: ctx.siteConfig,
                spec: effectiveSpec,
                rendererKind,
              });
          contentChanged = latestCached.contentHash !== expectedHash;
        }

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
          const artifacts = await signCachedPdfArtifacts(runtime, {
            ctx,
            manifest: latestCached,
            nowMs,
          });
          cachedRenderPayload = {
            content_hash: latestCached.contentHash,
            compiled_at: latestCached.compiledAt,
            renderer: latestCached.renderer,
            up_to_date: !contentChanged,
            spec: latestCached.spec,
            report: latestCached.report,
            artifacts,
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
        const requestData = await parseJsonRouteRequest(ctx, {
          expectedPath: BOOK_PUBLISHING_COMPILE_ROUTE,
          schema: CompileBookRequestSchema,
          invalidMessage: 'Invalid book compile request.',
        });

        const serverPorts = ctx.ports as KinloomServerPorts;
        const [{ config, secrets }, rawBundle] = await Promise.all([
          loadEffectiveConfigAndSecrets(runtime, serverPorts),
          loadArchiveBundleForBook(serverPorts, ctx.siteConfig),
        ]);
        const nowIso = serverPorts.clock.nowIso();
        const nowMs = Date.parse(nowIso) || Date.now();
        const normalizedSpec = normalizeBookRenderSpec(requestData, config);
        const activePdfRenderer = runtime.requirePdfRenderer({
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
        const privateBlocked = normalizedSpec.edition === 'private' && requestData.includeLiving !== true;
        if (!privateBlocked) {
          const cached = await loadCachedRenderManifest(serverPorts, cacheManifestKey(contentHash));
          const needsReviewAck =
            cached &&
            normalizedSpec.edition === 'public' &&
            cached.report.privacy.reviewFlagsDetected > 0 &&
            requestData.acknowledgeReviewFlags !== true;
          if (cached && !needsReviewAck) {
            // Keep latest pointer aligned with the most recently requested cached spec
            await saveCachedRenderManifest(serverPorts, cached);

            let inlineBase64:
              | { readonly interior_pdf_base64: string; readonly cover_pdf_base64: string }
              | undefined;
            if (requestData.includeInlineBase64) {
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

            const artifacts = await signCachedPdfArtifacts(runtime, {
              ctx,
              manifest: cached,
              nowMs,
              inlineBase64,
            });

            return jsonResponse(
              {
                cached: true,
                content_hash: contentHash,
                compiled_at: cached.compiledAt,
                spec: cached.spec,
                report: cached.report,
                renderer: cached.renderer,
                artifacts,
              },
              200,
              { 'cache-control': 'no-store' }
            );
          }
        }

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
            trimPreset: normalizedSpec.trimPreset,
            binding: normalizedSpec.binding,
            paperStock: normalizedSpec.paperStock,
            edition: normalizedSpec.edition,
            includeLiving: requestData.includeLiving,
            allowLivingPortraits: requestData.allowLivingPortraits,
            acknowledgeReviewFlags: requestData.acknowledgeReviewFlags,
            branchId: requestData.branchId,
            rootPersonId: requestData.rootPersonId,
            proofMarks: requestData.proofMarks,
          },
        });

        const adminFormat = inferDownloadFormatFromTrimPreset(normalizedSpec.trimPreset);
        const rendered = await renderStoreAndCacheBookPdfs({
          runtime,
          ctx,
          ports: serverPorts,
          pdfRenderer: activePdfRenderer,
          compiled,
          contentHash,
          nowIso,
          nowMs,
          format: adminFormat,
          spec: normalizedSpec,
          extraManifestKeys: !normalizedSpec.branchId ? [memberFormatCacheKey(adminFormat)] : [],
          includeInlineBase64: requestData.includeInlineBase64,
        });

        return jsonResponse(
          {
            cached: false,
            content_hash: contentHash,
            compiled_at: nowIso,
            spec: normalizedSpec,
            report: compiled.report,
            renderer: activePdfRenderer.adapterKind,
            artifacts: rendered.artifacts,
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
  ];
}
