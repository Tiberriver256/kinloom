import type { KinloomServerPluginRoute } from '@kinloom/core';
import { base64UrlEncodeBytes, sha256Hex } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import { jsonResponse } from '../../http/httpPrimitives.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import {
  computeLightweightAdminReadiness,
  loadArchiveBundleForBook,
  mapPrivacyError,
  wrapBookRenderError,
} from './archiveReadiness.js';
import {
  artifactMediaKey,
  BOOK_RENDER_CACHE_LATEST_KEY,
  type CachedBookRenderManifest,
  cachedArtifactIdsForHash,
  cacheManifestKey,
  computeBookContentHash,
  computeLegacyBookContentHashV1,
  inferDownloadFormatFromTrimPreset,
  isV2ContentHashManifest,
  loadCachedRenderManifest,
  memberFormatCacheKey,
  normalizeBookRenderSpec,
  type SignedArtifactResult,
  saveCachedRenderManifest,
  signExistingArtifactToken,
  storeSignedArtifact,
} from './artifactCache.js';
import { compileArchivalBook } from './compiler.js';
import { CompileBookRequestSchema } from './httpRouteSchemas.js';
import { prepareBookMediaForServerRender } from './mediaHydration.js';
import { loadEffectiveConfigAndSecrets, resolveActivePublisherLabel } from './pluginSettings.js';
import { type BookPublishingRuntimeContext, parseReferenceYear } from './runtimeContext.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_ROUTE,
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
        if (ctx.url.pathname.replace(/\/+$/, '') !== BOOK_PUBLISHING_STATUS_ROUTE) {
          throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
        }
        const serverPorts = ctx.ports as KinloomServerPorts;
        const { config, secrets } = await loadEffectiveConfigAndSecrets(runtime, serverPorts);
        const bundle = await loadArchiveBundleForBook(serverPorts, ctx.siteConfig);
        const nowIso = serverPorts.clock.nowIso();

        const jobsStore = runtime.resolveJobsStore(ctx);
        const jobs = await jobsStore.listJobs();
        const activePdfRenderer = runtime.resolvePdfRenderer({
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
          const [interiorToken, coverToken] = await Promise.all([
            signExistingArtifactToken(runtime, {
              ctx,
              artifactId: latestCached.interiorArtifactId,
              fileName: 'kinloom-book-interior.pdf',
              nowMs,
            }),
            signExistingArtifactToken(runtime, {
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
        const { config, secrets } = await loadEffectiveConfigAndSecrets(runtime, serverPorts);
        const rawBundle = await loadArchiveBundleForBook(serverPorts, ctx.siteConfig);
        const nowIso = serverPorts.clock.nowIso();
        const nowMs = Date.parse(nowIso) || Date.now();
        const normalizedSpec = normalizeBookRenderSpec(parsed.data, config);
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
              signExistingArtifactToken(runtime, {
                ctx,
                artifactId: cached.interiorArtifactId,
                fileName: 'kinloom-book-interior.pdf',
                nowMs,
              }),
              signExistingArtifactToken(runtime, {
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

        const { bundle, imageDimensionsByFile } = await prepareBookMediaForServerRender(runtime, {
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
        let interiorArtifact: SignedArtifactResult;
        try {
          interiorPdf = await activePdfRenderer.renderInterior(compiled);
          interiorArtifact = await storeSignedArtifact(runtime, {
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
        let coverArtifact: SignedArtifactResult;
        try {
          coverPdf = await activePdfRenderer.renderCover(compiled, compiled.report.coverDimensions);
          coverArtifact = await storeSignedArtifact(runtime, {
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
          contentHashVersion: 2,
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
  ];
}
