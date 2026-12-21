import type { BookIntermediateRepresentation, KinloomServerPluginRoute } from '@kinloom/core';
import { z } from 'zod';
import { base64UrlEncodeBytes, randomBase64Url, sha256Hex } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import { jsonResponse } from '../../http/httpPrimitives.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import {
  MEDIA_CONTENT_SECURITY_POLICY,
  PDF_MEDIA_CONTENT_SECURITY_POLICY,
} from '../../http/securityHeaders.js';
import { isMediaBlobLinkedToLiving } from '../../services/mediaService.js';
import {
  buildEpubBuildReportFromIr,
  buildPublicRedactedArchiveForReadiness,
  computeFastPublicReadinessCounts,
  computeLightweightAdminReadiness,
  loadArchiveBundleFastForStatus,
  loadArchiveBundleForBook,
  mapPrivacyError,
  serializeVolumePlan,
  wrapBookRenderError,
} from './archiveReadiness.js';
import {
  artifactMediaKey,
  BOOK_RENDER_CACHE_LATEST_KEY,
  type CachedBookRenderManifest,
  cachedArtifactIdsForHash,
  cachedEpubArtifactIdForHash,
  cacheManifestKey,
  computeBookContentHash,
  deleteArtifactObjects,
  EPUB_IR_RENDERER_KIND,
  inferDownloadFormatFromTrimPreset,
  isEpubArtifactId,
  isZipArtifactId,
  loadCachedRenderManifest,
  memberFormatCacheKey,
  memberVolumeCacheKey,
  type NormalizedBookRenderSpec,
  normalizeBookRenderSpec,
  resolveMemberTrimPresetForFormat,
  type SignedArtifactResult,
  saveCachedRenderManifest,
  signExistingArtifactToken,
  storeSignedArtifact,
  verifyArtifactToken,
} from './artifactCache.js';
import { compileBookIr } from './bookIrCompiler.js';
import { compileArchivalBook } from './compiler.js';
import {
  buildFallbackEpubCoverPngAsync,
  buildShelfCoverSvg,
  type EpubResolvedMediaAsset,
  emitEpubFromBookIrAsync,
} from './epubFromIr.js';
import { computeCoverDimensionsOffline, resolveLuluPodPackageId } from './geometry.js';
import {
  EPUB_COVER_HEIGHT_PX,
  EPUB_COVER_WIDTH_PX,
  hasMutableArchiveMediaPaths,
  hydrateBookMediaForEpub,
  inferImageMimeFromPath,
  isValidBookMediaStoreKey,
  prepareBookMediaForServerRender,
  probeArchiveMediaBytes,
  rasterizeEpubCoverWithTimeout,
  readCachedArchiveMediaBytes,
  verifyBookMediaToken,
} from './mediaHydration.js';
import { loadEffectiveConfigAndSecrets, resolveActivePublisherLabel } from './pluginSettings.js';
import { createMockBookPublisherAdapter, mapLuluStatusToBookPrintJobStatus } from './publishers.js';
import {
  BOOK_PUBLISHING_MEDIA_ROUTE,
  type BookPublishingRuntimeContext,
  parseReferenceYear,
} from './runtimeContext.js';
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
  BookBindingStyleSchema,
  type BookDownloadFormat,
  BookDownloadFormatSchema,
  BookEditionSchema,
  BookPaperStockSchema,
  type BookPhysicalSpec,
  type BookPrintJobRecord,
  BookShippingAddressSchema,
  BookShippingLevelSchema,
  type BookTrimPresetId,
  BookTrimPresetIdSchema,
} from './types.js';
import { type BookVolumePlan, filterBundleForBookVolume, planArchivalBookVolumes } from './volumePlanner.js';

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

function createStatusAndCompileRoutes(runtime: BookPublishingRuntimeContext): KinloomServerPluginRoute[] {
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
        const { config, secrets } = await loadEffectiveConfigAndSecrets(runtime, serverPorts);
        const activePdfRenderer = runtime.resolvePdfRenderer({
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
          epub: portraitPlans.byBranch,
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
            signExistingArtifactToken(runtime, {
              ctx,
              artifactId: safeCached.interiorArtifactId,
              fileName: 'kinloom-book-interior.pdf',
              nowMs,
            }),
            signExistingArtifactToken(runtime, {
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
              const epubTok = await signExistingArtifactToken(runtime, {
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
                signExistingArtifactToken(runtime, {
                  ctx,
                  artifactId: fmtCached.interiorArtifactId,
                  fileName: `kinloom-book-${fmt}-interior.pdf`,
                  nowMs,
                }),
                signExistingArtifactToken(runtime, {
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
        const volumeCacheTasks: Promise<void>[] = [];
        if (pdfAvailable) {
          const formatPlanPairs: readonly [BookDownloadFormat, BookVolumePlan][] = [
            ['portrait-pdf', portraitPlans.complete],
            ['landscape-pdf', landscapePlans.complete],
          ];
          for (const [fmt, plan] of formatPlanPairs) {
            if (!plan.isMultiVolume) continue;
            for (const vol of plan.volumes) {
              volumeCacheTasks.push(
                (async () => {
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
                    signExistingArtifactToken(runtime, {
                      ctx,
                      artifactId: volCached.interiorArtifactId,
                      fileName: `kinloom-book-${fmt}-vol-${vol.volumeNumber}-interior.pdf`,
                      nowMs,
                    }),
                    signExistingArtifactToken(runtime, {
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
                })()
              );
            }
          }
        }
        if (portraitPlans.complete.isMultiVolume) {
          for (const vol of portraitPlans.complete.volumes) {
            volumeCacheTasks.push(
              (async () => {
                const volCached = await loadCachedRenderManifest(
                  serverPorts,
                  memberVolumeCacheKey('epub', '', vol.volumeNumber)
                );
                if (
                  !volCached ||
                  volCached.renderer !== EPUB_IR_RENDERER_KIND ||
                  volCached.spec.edition !== 'public' ||
                  volCached.spec.includeLiving ||
                  volCached.spec.allowLivingPortraits ||
                  !volCached.epubArtifactId
                ) {
                  return;
                }
                const volBundle = filterBundleForBookVolume(bundle, vol.personIds);
                const volHash = await computeBookContentHash({
                  bundle: volBundle,
                  siteConfig: ctx.siteConfig,
                  spec: volCached.spec,
                  rendererKind: EPUB_IR_RENDERER_KIND,
                });
                const epubTok = await signExistingArtifactToken(runtime, {
                  ctx,
                  artifactId: volCached.epubArtifactId,
                  fileName: `kinloom-family-book-vol-${vol.volumeNumber}.epub`,
                  nowMs,
                });
                cachedRendersByVolume[`epub::::vol-${vol.volumeNumber}`] = {
                  content_hash: volCached.contentHash,
                  compiled_at: volCached.compiledAt,
                  renderer: volCached.renderer,
                  format: 'epub',
                  volume_number: vol.volumeNumber,
                  total_volumes: portraitPlans.complete.totalVolumes,
                  volume_title: vol.title,
                  up_to_date: volCached.contentHash === volHash,
                  spec: volCached.spec,
                  report: volCached.report,
                  artifacts: {
                    interior_pdf_url: '',
                    cover_pdf_url: '',
                    interior_bytes: 0,
                    cover_bytes: 0,
                    epub_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${epubTok.token}`,
                    epub_bytes: volCached.epubBytes ?? 0,
                    expires_at: epubTok.expiresAtIso,
                  },
                };
              })()
            );
          }
        }
        if (volumeCacheTasks.length > 0) {
          await Promise.all(volumeCacheTasks);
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
          const { config, secrets } = await loadEffectiveConfigAndSecrets(runtime, serverPorts);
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
            const rawQueryVolume = ctx.url.searchParams.get('volume')?.trim();
            let queryVolumeNumber: number | undefined;
            if (rawQueryVolume !== undefined && rawQueryVolume.length > 0) {
              if (!/^\d+$/.test(rawQueryVolume)) {
                throw new KinloomHttpError(
                  422,
                  'INVALID_VOLUME_NUMBER',
                  'Query parameter volume must be a positive integer.'
                );
              }
              const parsedQueryVol = Number.parseInt(rawQueryVolume, 10);
              if (!Number.isSafeInteger(parsedQueryVol) || parsedQueryVol < 1) {
                throw new KinloomHttpError(
                  422,
                  'INVALID_VOLUME_NUMBER',
                  'Query parameter volume must be a positive integer.'
                );
              }
              queryVolumeNumber = parsedQueryVol;
            }
            const requestedEpubVolumeNumber = parsed.data.volumeNumber ?? queryVolumeNumber;
            const epubBaseTitle = normalizedSpec.title || ctx.siteConfig.site.title || 'Family Archive';
            const epubReferenceYear = parseReferenceYear(nowIso);
            const epubPlanOptions = {
              trimPreset: normalizedSpec.trimPreset,
              binding: normalizedSpec.binding,
              paperStock: normalizedSpec.paperStock,
              edition: 'public' as const,
              includeLiving: false,
              allowLivingPortraits: false,
              branchId: normalizedSpec.branchId || undefined,
            };

            const trySignCachedEpubResponse = async (
              cachedEpub: CachedBookRenderManifest | null,
              contentHashValue: string,
              selected: BookVolumePlan['volumes'][number] | undefined,
              totalVolumes: number
            ): Promise<Record<string, unknown> | null> => {
              if (
                !cachedEpub?.epubArtifactId ||
                cachedEpub.renderer !== EPUB_IR_RENDERER_KIND ||
                cachedEpub.spec.edition !== 'public' ||
                cachedEpub.spec.includeLiving
              ) {
                return null;
              }
              const epubHead = await serverPorts.mediaStore.head(artifactMediaKey(cachedEpub.epubArtifactId));
              if (!epubHead.exists) {
                return null;
              }
              const epubArtifact = await signExistingArtifactToken(runtime, {
                ctx,
                artifactId: cachedEpub.epubArtifactId,
                fileName: selected
                  ? `kinloom-family-book-vol-${selected.volumeNumber}.epub`
                  : 'kinloom-family-book.epub',
                nowMs,
              });
              return {
                cached: true,
                format: 'epub',
                volume_number: selected?.volumeNumber ?? null,
                total_volumes: totalVolumes,
                volume_title: selected?.title ?? null,
                content_hash: contentHashValue,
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
            };

            const { redactedBundle: epubRedactedBundle } = buildPublicRedactedArchiveForReadiness({
              bundle: rawBundle,
              siteConfig: ctx.siteConfig,
              referenceYear: epubReferenceYear,
            });
            const cachedEpubMediaBytes = await readCachedArchiveMediaBytes({
              bundle: epubRedactedBundle,
              ports: serverPorts,
              origin: ctx.url.origin,
            });

            if (
              cachedEpubMediaBytes === null &&
              !hasMutableArchiveMediaPaths(epubRedactedBundle, ctx.url.origin)
            ) {
              if (requestedEpubVolumeNumber === undefined || requestedEpubVolumeNumber === 1) {
                const singleEpubHash = await computeBookContentHash({
                  bundle: rawBundle,
                  siteConfig: ctx.siteConfig,
                  spec: normalizedSpec,
                  rendererKind: EPUB_IR_RENDERER_KIND,
                });
                const singleCachedEpub = await loadCachedRenderManifest(
                  serverPorts,
                  cacheManifestKey(singleEpubHash)
                );
                if (singleCachedEpub && singleCachedEpub.spec.volumeNumber === undefined) {
                  const cachedPayload = await trySignCachedEpubResponse(
                    singleCachedEpub,
                    singleEpubHash,
                    undefined,
                    1
                  );
                  if (cachedPayload) {
                    return cachedPayload;
                  }
                }
              }

              const unprobedEpubPlan = planArchivalBookVolumes({
                bundle: rawBundle,
                siteConfig: ctx.siteConfig,
                options: epubPlanOptions,
              });
              const fallbackVolNum = requestedEpubVolumeNumber ?? 1;
              if (
                unprobedEpubPlan.isMultiVolume &&
                fallbackVolNum >= 1 &&
                fallbackVolNum <= unprobedEpubPlan.totalVolumes
              ) {
                const fallbackSelected = unprobedEpubPlan.volumes[fallbackVolNum - 1];
                if (fallbackSelected) {
                  const fallbackSpec: NormalizedBookRenderSpec = {
                    ...normalizedSpec,
                    title: `${epubBaseTitle} — ${fallbackSelected.title}`,
                    subtitle: fallbackSelected.subtitle,
                    volumeNumber: fallbackSelected.volumeNumber,
                  };
                  const fallbackBundle = filterBundleForBookVolume(rawBundle, fallbackSelected.personIds);
                  const fallbackHash = await computeBookContentHash({
                    bundle: fallbackBundle,
                    siteConfig: ctx.siteConfig,
                    spec: fallbackSpec,
                    rendererKind: EPUB_IR_RENDERER_KIND,
                  });
                  const fallbackCached = await loadCachedRenderManifest(
                    serverPorts,
                    cacheManifestKey(fallbackHash)
                  );
                  if (fallbackCached && fallbackCached.spec.volumeNumber === fallbackSelected.volumeNumber) {
                    const cachedPayload = await trySignCachedEpubResponse(
                      fallbackCached,
                      fallbackHash,
                      fallbackSelected,
                      unprobedEpubPlan.totalVolumes
                    );
                    if (cachedPayload) {
                      return cachedPayload;
                    }
                  }
                }
              }
            }

            const epubMediaBytesByFile =
              cachedEpubMediaBytes ??
              (await probeArchiveMediaBytes({
                bundle: epubRedactedBundle,
                ports: serverPorts,
                origin: ctx.url.origin,
              }));
            const epubVolumePlan = planArchivalBookVolumes({
              bundle: rawBundle,
              siteConfig: ctx.siteConfig,
              mediaBytesByFile: epubMediaBytesByFile,
              options: epubPlanOptions,
            });
            if (
              requestedEpubVolumeNumber !== undefined &&
              (requestedEpubVolumeNumber < 1 ||
                requestedEpubVolumeNumber > Math.max(1, epubVolumePlan.totalVolumes))
            ) {
              throw new KinloomHttpError(
                422,
                'INVALID_VOLUME_NUMBER',
                `Requested volume ${requestedEpubVolumeNumber} is out of range (1–${Math.max(1, epubVolumePlan.totalVolumes)}).`
              );
            }
            const selectedEpubVolume = epubVolumePlan.isMultiVolume
              ? epubVolumePlan.volumes[(requestedEpubVolumeNumber ?? 1) - 1]
              : undefined;
            const effectiveEpubSpec: NormalizedBookRenderSpec = selectedEpubVolume
              ? {
                  ...normalizedSpec,
                  title: `${epubBaseTitle} — ${selectedEpubVolume.title}`,
                  subtitle: selectedEpubVolume.subtitle,
                  volumeNumber: selectedEpubVolume.volumeNumber,
                }
              : normalizedSpec;
            const targetEpubBundle = selectedEpubVolume
              ? filterBundleForBookVolume(rawBundle, selectedEpubVolume.personIds)
              : rawBundle;

            const epubContentHash = await computeBookContentHash({
              bundle: targetEpubBundle,
              siteConfig: ctx.siteConfig,
              spec: effectiveEpubSpec,
              rendererKind: EPUB_IR_RENDERER_KIND,
            });
            const cachedEpub = await loadCachedRenderManifest(serverPorts, cacheManifestKey(epubContentHash));
            const cachedEpubPayload = await trySignCachedEpubResponse(
              cachedEpub,
              epubContentHash,
              selectedEpubVolume,
              epubVolumePlan.totalVolumes
            );
            if (cachedEpubPayload) {
              return cachedEpubPayload;
            }

            const epubVolumePrefix = selectedEpubVolume ? `${selectedEpubVolume.title} · ` : '';
            const hydratedMedia = await hydrateBookMediaForEpub({
              bundle: targetEpubBundle,
              ctx,
              ports: serverPorts,
              includeLiving: false,
              allowLivingPortraits: false,
              branchId: effectiveEpubSpec.branchId || undefined,
              referenceYear: epubReferenceYear,
              onProgress: (completed, total) => {
                const pct = total > 0 ? Math.min(36, 10 + Math.round((completed / total) * 26)) : 20;
                emitProgress?.({
                  type: 'progress',
                  stage: 'preparing_media',
                  percent: pct,
                  message: `${epubVolumePrefix}Preparing archival photos & portraits (${completed} of ${total})…`,
                  completed,
                  total,
                });
              },
            });

            emitProgress?.({
              type: 'progress',
              stage: 'typesetting',
              percent: 45,
              message: `${epubVolumePrefix}Building Kindle EPUB 3.0 chapters, charts, endnotes & index…`,
            });
            let ir: BookIntermediateRepresentation;
            let epubResult: Awaited<ReturnType<typeof emitEpubFromBookIrAsync>>;
            try {
              ir = await compileBookIr({
                bundle: targetEpubBundle,
                siteConfig: ctx.siteConfig,
                options: {
                  title: effectiveEpubSpec.title || undefined,
                  subtitle: effectiveEpubSpec.subtitle || undefined,
                  edition: 'public',
                  includeLiving: false,
                  allowLivingPortraits: false,
                  acknowledgeReviewFlags: true,
                  branchId: effectiveEpubSpec.branchId || undefined,
                  generatedAtIso: nowIso,
                  referenceYear: epubReferenceYear,
                  imageDimensionsByFile: hydratedMedia.imageDimensionsByFile,
                },
              });
              const personVolumeMap: Record<string, number> | undefined = selectedEpubVolume
                ? Object.fromEntries(
                    epubVolumePlan.volumes.flatMap((vol) =>
                      vol.personIds.map((pid) => [pid, vol.volumeNumber])
                    )
                  )
                : undefined;
              const coverSvg = buildShelfCoverSvg(
                ir,
                undefined,
                selectedEpubVolume
                  ? {
                      volumeNumber: selectedEpubVolume.volumeNumber,
                      totalVolumes: epubVolumePlan.totalVolumes,
                      yearSpanLabel: selectedEpubVolume.subtitle,
                    }
                  : undefined
              );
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
                onWebpMedia: 'skip',
                ...(selectedEpubVolume
                  ? {
                      volumeContext: {
                        volumeNumber: selectedEpubVolume.volumeNumber,
                        totalVolumes: epubVolumePlan.totalVolumes,
                        collectionTitle: epubBaseTitle,
                        yearSpanLabel: selectedEpubVolume.subtitle,
                        personVolumeMap,
                      },
                    }
                  : {}),
              });
            } catch (err) {
              throw wrapBookRenderError('building the Kindle EPUB 3.0 edition', err);
            }
            const epubReport = buildEpubBuildReportFromIr({
              ir,
              spec: effectiveEpubSpec,
              chapterCount: epubResult.chapterCount,
            });
            emitProgress?.({
              type: 'progress',
              stage: 'saving',
              percent: 88,
              message: `${epubVolumePrefix}Saving & signing Kindle EPUB file…`,
            });
            const epubArtifactId = cachedEpubArtifactIdForHash(
              epubContentHash,
              selectedEpubVolume?.volumeNumber
            );
            const epubArtifact = await storeSignedArtifact(runtime, {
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
              spec: effectiveEpubSpec,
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
            if (!effectiveEpubSpec.branchId) {
              if (selectedEpubVolume) {
                await serverPorts.mediaStore.put({
                  key: memberVolumeCacheKey('epub', '', selectedEpubVolume.volumeNumber),
                  body: epubManifestBody.buffer.slice(0),
                  contentType: 'application/json',
                  sha256: epubManifestSha,
                });
              } else {
                await serverPorts.mediaStore.put({
                  key: memberFormatCacheKey('epub'),
                  body: epubManifestBody.buffer.slice(0),
                  contentType: 'application/json',
                  sha256: epubManifestSha,
                });
              }
            }
            const combinedWarnings = [...hydratedMedia.warnings, ...(epubResult.warnings ?? [])];
            return {
              cached: false,
              format: 'epub',
              volume_number: selectedEpubVolume?.volumeNumber ?? null,
              total_volumes: epubVolumePlan.totalVolumes,
              volume_title: selectedEpubVolume?.title ?? null,
              content_hash: epubContentHash,
              compiled_at: nowIso,
              spec: effectiveEpubSpec,
              report: epubReport,
              renderer: EPUB_IR_RENDERER_KIND,
              ...(combinedWarnings.length > 0 ? { warnings: combinedWarnings } : {}),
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

          const activePdfRenderer = runtime.resolvePdfRenderer({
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

          const requestedVolumeNumber = parsed.data.volumeNumber;
          const baseTitle = normalizedSpec.title || ctx.siteConfig.site.title || 'Family Archive';
          const buildPlanOptions = {
            trimPreset: normalizedSpec.trimPreset,
            binding: normalizedSpec.binding,
            paperStock: normalizedSpec.paperStock,
            edition: 'public' as const,
            includeLiving: false,
            allowLivingPortraits: false,
            branchId: normalizedSpec.branchId || undefined,
          };

          const buildVolumeRenderInputs = (plan: BookVolumePlan) => {
            if (
              requestedVolumeNumber !== undefined &&
              (requestedVolumeNumber < 1 || requestedVolumeNumber > Math.max(1, plan.totalVolumes))
            ) {
              throw new KinloomHttpError(
                422,
                'INVALID_VOLUME_NUMBER',
                `Requested volume ${requestedVolumeNumber} is out of range (1–${Math.max(1, plan.totalVolumes)}).`
              );
            }
            const selected = plan.isMultiVolume ? plan.volumes[(requestedVolumeNumber ?? 1) - 1] : undefined;
            const spec: NormalizedBookRenderSpec = selected
              ? {
                  ...normalizedSpec,
                  title: `${baseTitle} — ${selected.title}`,
                  subtitle: selected.subtitle,
                  volumeNumber: selected.volumeNumber,
                }
              : normalizedSpec;
            const target = selected ? filterBundleForBookVolume(rawBundle, selected.personIds) : rawBundle;
            return { selected, spec, target };
          };

          const trySignCachedPdfResponse = async (
            cached: CachedBookRenderManifest | null,
            contentHashValue: string,
            selected: BookVolumePlan['volumes'][number] | undefined,
            totalVolumes: number
          ): Promise<Record<string, unknown> | null> => {
            if (
              cached?.spec.edition !== 'public' ||
              cached.spec.includeLiving ||
              !cached.interiorArtifactId ||
              !cached.coverArtifactId
            ) {
              return null;
            }
            const [intHead, covHead] = await Promise.all([
              serverPorts.mediaStore.head(artifactMediaKey(cached.interiorArtifactId)),
              serverPorts.mediaStore.head(artifactMediaKey(cached.coverArtifactId)),
            ]);
            if (!intHead.exists || !covHead.exists) {
              return null;
            }
            const [interiorArtifact, coverArtifact] = await Promise.all([
              signExistingArtifactToken(runtime, {
                ctx,
                artifactId: cached.interiorArtifactId,
                fileName: selected
                  ? `kinloom-book-${effectiveFormat}-vol-${selected.volumeNumber}-interior.pdf`
                  : 'kinloom-book-interior.pdf',
                nowMs,
              }),
              signExistingArtifactToken(runtime, {
                ctx,
                artifactId: cached.coverArtifactId,
                fileName: selected
                  ? `kinloom-book-${effectiveFormat}-vol-${selected.volumeNumber}-cover.pdf`
                  : 'kinloom-book-cover.pdf',
                nowMs,
              }),
            ]);
            return {
              cached: true,
              format: effectiveFormat,
              volume_number: selected?.volumeNumber ?? null,
              total_volumes: totalVolumes,
              volume_title: selected?.title ?? null,
              content_hash: contentHashValue,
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
          };

          const { redactedBundle: publicRedactedBundle } = buildPublicRedactedArchiveForReadiness({
            bundle: rawBundle,
            siteConfig: ctx.siteConfig,
            referenceYear: parseReferenceYear(nowIso),
          });

          const cachedMediaBytes = await readCachedArchiveMediaBytes({
            bundle: publicRedactedBundle,
            ports: serverPorts,
            origin: ctx.url.origin,
          });

          if (
            cachedMediaBytes === null &&
            !hasMutableArchiveMediaPaths(publicRedactedBundle, ctx.url.origin)
          ) {
            if (requestedVolumeNumber === undefined || requestedVolumeNumber === 1) {
              const singleVolumeHash = await computeBookContentHash({
                bundle: rawBundle,
                siteConfig: ctx.siteConfig,
                spec: normalizedSpec,
                rendererKind: activePdfRenderer.adapterKind,
              });
              const singleCached = await loadCachedRenderManifest(
                serverPorts,
                cacheManifestKey(singleVolumeHash)
              );
              if (singleCached && singleCached.spec.volumeNumber === undefined) {
                const cachedPayload = await trySignCachedPdfResponse(
                  singleCached,
                  singleVolumeHash,
                  undefined,
                  1
                );
                if (cachedPayload) {
                  return cachedPayload;
                }
              }
            }

            const unprobedVolumePlan = planArchivalBookVolumes({
              bundle: rawBundle,
              siteConfig: ctx.siteConfig,
              options: buildPlanOptions,
            });
            const fallbackVolumeNumber = requestedVolumeNumber ?? 1;
            if (
              unprobedVolumePlan.isMultiVolume &&
              fallbackVolumeNumber >= 1 &&
              fallbackVolumeNumber <= unprobedVolumePlan.totalVolumes
            ) {
              const fallbackSelected = unprobedVolumePlan.volumes[fallbackVolumeNumber - 1];
              if (fallbackSelected) {
                const fallbackSpec: NormalizedBookRenderSpec = {
                  ...normalizedSpec,
                  title: `${baseTitle} — ${fallbackSelected.title}`,
                  subtitle: fallbackSelected.subtitle,
                  volumeNumber: fallbackSelected.volumeNumber,
                };
                const fallbackBundle = filterBundleForBookVolume(rawBundle, fallbackSelected.personIds);
                const fallbackHash = await computeBookContentHash({
                  bundle: fallbackBundle,
                  siteConfig: ctx.siteConfig,
                  spec: fallbackSpec,
                  rendererKind: activePdfRenderer.adapterKind,
                });
                const fallbackCached = await loadCachedRenderManifest(
                  serverPorts,
                  cacheManifestKey(fallbackHash)
                );
                if (fallbackCached && fallbackCached.spec.volumeNumber === fallbackSelected.volumeNumber) {
                  const cachedPayload = await trySignCachedPdfResponse(
                    fallbackCached,
                    fallbackHash,
                    fallbackSelected,
                    unprobedVolumePlan.totalVolumes
                  );
                  if (cachedPayload) {
                    return cachedPayload;
                  }
                }
              }
            }
          }

          const mediaBytesByFile =
            cachedMediaBytes ??
            (await probeArchiveMediaBytes({
              bundle: publicRedactedBundle,
              ports: serverPorts,
              origin: ctx.url.origin,
            }));
          const volumePlan = planArchivalBookVolumes({
            bundle: rawBundle,
            siteConfig: ctx.siteConfig,
            mediaBytesByFile,
            options: buildPlanOptions,
          });
          const {
            selected: selectedVolume,
            spec: effectiveSpec,
            target: targetBundle,
          } = buildVolumeRenderInputs(volumePlan);
          const volumePrefix = selectedVolume ? `${selectedVolume.title} · ` : '';

          const contentHash = await computeBookContentHash({
            bundle: targetBundle,
            siteConfig: ctx.siteConfig,
            spec: effectiveSpec,
            rendererKind: activePdfRenderer.adapterKind,
          });

          const cached = await loadCachedRenderManifest(serverPorts, cacheManifestKey(contentHash));
          const cachedPayload = await trySignCachedPdfResponse(
            cached,
            contentHash,
            selectedVolume,
            volumePlan.totalVolumes
          );
          if (cachedPayload) {
            return cachedPayload;
          }

          const { bundle, imageDimensionsByFile } = await prepareBookMediaForServerRender(runtime, {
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
          let interiorArtifact: SignedArtifactResult;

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
          let coverArtifact: SignedArtifactResult;
          try {
            const coverPdf = await activePdfRenderer.renderCover(compiled, compiled.report.coverDimensions);
            coverBytesLen = coverPdf.byteLength;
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
              key: memberVolumeCacheKey(effectiveFormat, effectiveSpec.branchId, selectedVolume.volumeNumber),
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
  ];
}

function createFulfillmentRoutes(runtime: BookPublishingRuntimeContext): KinloomServerPluginRoute[] {
  return [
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
        const state = await loadEffectiveConfigAndSecrets(runtime, serverPorts);
        const provider = runtime.resolvePublisherProvider(state);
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
        const state = await loadEffectiveConfigAndSecrets(runtime, serverPorts);
        const provider = runtime.resolvePublisherProvider(state);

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
          quantity: parsed.data.quantity,
          interiorPdfUrl,
          coverPdfUrl,
          shippingAddress: parsed.data.shippingAddress,
          shippingLevel: parsed.data.shippingLevel ?? state.config.defaultShippingLevel,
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
        const state = await loadEffectiveConfigAndSecrets(runtime, serverPorts);
        const provider = runtime.resolvePublisherProvider(state);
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
  ];
}

function createMediaArtifactAndWebhookRoutes(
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

export function createBookPublishingHttpRoutes(
  runtime: BookPublishingRuntimeContext
): KinloomServerPluginRoute[] {
  return [
    ...createStatusAndCompileRoutes(runtime),
    ...createFulfillmentRoutes(runtime),
    ...createMediaArtifactAndWebhookRoutes(runtime),
  ];
}
