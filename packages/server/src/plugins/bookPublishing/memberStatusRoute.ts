import type { KinloomServerPluginRoute } from '@kinloom/core';
import { KinloomHttpError } from '../../errors.js';
import { jsonResponse } from '../../http/httpPrimitives.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import {
  buildPublicRedactedArchiveForReadiness,
  computeFastPublicReadinessCounts,
  loadArchiveBundleFastForStatus,
  serializeVolumePlan,
} from './archiveReadiness.js';
import {
  type ArtifactHeadExistsCache,
  BOOK_RENDER_CACHE_LATEST_KEY,
  type BookContentHashBundle,
  type BookContentHashSiteConfig,
  type CachedBookRenderManifest,
  computeArchiveBundleDigest,
  computeBookContentHash,
  computeLegacyBookContentHashV1,
  EPUB_IR_RENDERER_KIND,
  inferDownloadFormatFromTrimPreset,
  isV2ContentHashManifest,
  loadCachedRenderManifest,
  memberFormatCacheKey,
  memberVolumeCacheKey,
  serializeArchiveBundleForHash,
  signExistingArtifactToken,
} from './artifactCache.js';
import { probeArchiveMediaBytes } from './mediaHydration.js';
import { loadHeirloomRecipesForBook } from './memberCompileEpub.js';
import { loadEffectiveConfigAndSecrets } from './pluginSettings.js';
import { type BookPublishingRuntimeContext, parseReferenceYear } from './runtimeContext.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_ROUTE,
  BOOK_PUBLISHING_MEMBER_STATUS_ROUTE,
  BOOK_PUBLISHING_PLUGIN_ID,
  type BookDownloadFormat,
  type BookTrimPresetId,
} from './types.js';
import { type BookVolumePlan, filterBundleForBookVolume, planArchivalBookVolumes } from './volumePlanner.js';

export interface MemberStatusRouteDeps {
  readonly computeArchiveBundleDigest?: typeof computeArchiveBundleDigest | undefined;
  readonly serializeArchiveBundleForHash?: typeof serializeArchiveBundleForHash | undefined;
  readonly filterBundleForBookVolume?: typeof filterBundleForBookVolume | undefined;
}

interface LazyBundleHasher {
  computeExpectedHashForManifest(params: {
    readonly manifest: CachedBookRenderManifest;
    readonly rendererKind: string;
    readonly recipesDigest?: string | undefined;
  }): Promise<string>;
}

export function createMemberStatusRoute(
  runtime: BookPublishingRuntimeContext,
  deps?: MemberStatusRouteDeps
): KinloomServerPluginRoute {
  const computeDigest = deps?.computeArchiveBundleDigest ?? computeArchiveBundleDigest;
  const serializeBundle = deps?.serializeArchiveBundleForHash ?? serializeArchiveBundleForHash;
  const filterVolume = deps?.filterBundleForBookVolume ?? filterBundleForBookVolume;

  const createLazyBundleHasher = (
    targetBundle: BookContentHashBundle,
    siteConfig: BookContentHashSiteConfig
  ): LazyBundleHasher => {
    let v2Digest: string | null = null;
    let v1SerializedJson: string | null = null;
    return {
      async computeExpectedHashForManifest(params): Promise<string> {
        if (isV2ContentHashManifest(params.manifest)) {
          if (v2Digest === null) {
            v2Digest = await computeDigest(targetBundle);
          }
          return computeBookContentHash({
            archiveDigest: v2Digest,
            siteConfig,
            spec: params.manifest.spec,
            rendererKind: params.rendererKind,
            ...(params.recipesDigest !== undefined ? { recipesDigest: params.recipesDigest } : {}),
          });
        }
        if (v1SerializedJson === null) {
          v1SerializedJson = serializeBundle(targetBundle);
        }
        return computeLegacyBookContentHashV1({
          serializedArchiveJson: v1SerializedJson,
          siteConfig,
          spec: params.manifest.spec,
          rendererKind: params.rendererKind,
        });
      },
    };
  };

  return {
    method: 'GET',
    pathPrefix: BOOK_PUBLISHING_MEMBER_STATUS_ROUTE,
    minRole: 'viewer',
    async handle(ctx): Promise<Response> {
      if (ctx.url.pathname.replace(/\/+$/, '') !== BOOK_PUBLISHING_MEMBER_STATUS_ROUTE) {
        throw new KinloomHttpError(404, 'NOT_FOUND', `Route GET ${ctx.url.pathname} was not found.`);
      }
      const serverPorts = ctx.ports as KinloomServerPorts;
      const branchesPayload = ctx.siteConfig.branches.map((b) => ({ id: b.id, label: b.label }));
      const isLite = ctx.url.searchParams.get('lite') === '1';

      let config: Awaited<ReturnType<typeof loadEffectiveConfigAndSecrets>>['config'];
      let secrets: Awaited<ReturnType<typeof loadEffectiveConfigAndSecrets>>['secrets'];
      let preloadedBundle: Awaited<ReturnType<typeof loadArchiveBundleFastForStatus>> | null = null;
      if (isLite) {
        ({ config, secrets } = await loadEffectiveConfigAndSecrets(runtime, serverPorts));
      } else {
        const [configAndSecrets, loadedBundle] = await Promise.all([
          loadEffectiveConfigAndSecrets(runtime, serverPorts),
          loadArchiveBundleFastForStatus(serverPorts, ctx.siteConfig),
        ]);
        ({ config, secrets } = configAndSecrets);
        preloadedBundle = loadedBundle;
      }
      const activePdfRenderer = runtime.resolvePdfRenderer({
        config,
        secrets,
        browserBinding: serverPorts.browserBinding,
      });
      const rendererKind = activePdfRenderer?.adapterKind ?? 'unconfigured';
      const pdfAvailable = rendererKind !== 'unconfigured';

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

      const bundle = preloadedBundle ?? (await loadArchiveBundleFastForStatus(serverPorts, ctx.siteConfig));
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
      const headExistsCache: ArtifactHeadExistsCache = new Map();
      const fullArchiveHasher = createLazyBundleHasher(bundle, ctx.siteConfig);

      const latestCached = await loadCachedRenderManifest(
        serverPorts,
        BOOK_RENDER_CACHE_LATEST_KEY,
        headExistsCache
      );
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
          (await fullArchiveHasher.computeExpectedHashForManifest({
            manifest: safeCached,
            rendererKind,
          }));
      const safeCachedSpecJson = safeCached ? JSON.stringify(safeCached.spec) : null;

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
      const loadedFormatManifests = await Promise.all(
        formatChecks.map(async (fmt) => {
          if (fmt !== 'epub' && !pdfAvailable) {
            return { fmt, fmtCached: null };
          }
          const fmtCached = await loadCachedRenderManifest(
            serverPorts,
            memberFormatCacheKey(fmt),
            headExistsCache
          );
          if (
            !fmtCached ||
            fmtCached.spec.edition !== 'public' ||
            fmtCached.spec.includeLiving ||
            fmtCached.spec.allowLivingPortraits ||
            fmtCached.spec.branchId ||
            fmtCached.spec.volumeNumber !== undefined
          ) {
            return { fmt, fmtCached: null };
          }
          return { fmt, fmtCached };
        })
      );
      const epubRecipesDigest = config.includeHeirloomRecipes
        ? (await loadHeirloomRecipesForBook(serverPorts, true)).recipesDigest
        : undefined;
      for (const { fmt, fmtCached } of loadedFormatManifests) {
        if (!fmtCached) {
          continue;
        }
        let upToDate: boolean;
        if (
          safeCached &&
          fmt !== 'epub' &&
          fmtCached.contentHash === safeCached.contentHash &&
          isV2ContentHashManifest(fmtCached) === isV2ContentHashManifest(safeCached) &&
          JSON.stringify(fmtCached.spec) === safeCachedSpecJson
        ) {
          upToDate = !contentChanged;
        } else {
          const fmtHash = await fullArchiveHasher.computeExpectedHashForManifest({
            manifest: fmtCached,
            rendererKind: fmt === 'epub' ? EPUB_IR_RENDERER_KIND : rendererKind,
            ...(fmt === 'epub' ? { recipesDigest: epubRecipesDigest } : {}),
          });
          upToDate = fmtCached.contentHash === fmtHash;
        }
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
      }

      const cachedRendersByVolume: Record<string, Record<string, unknown>> = {};
      const volumeHasherByPersonIdsKey = new Map<string, LazyBundleHasher>();
      const getVolumeHasher = (personIds: readonly string[]): LazyBundleHasher => {
        const key = [...new Set(personIds)].sort().join('\0');
        let hasher = volumeHasherByPersonIdsKey.get(key);
        if (!hasher) {
          const volBundle = filterVolume(bundle, personIds);
          hasher = createLazyBundleHasher(volBundle, ctx.siteConfig);
          volumeHasherByPersonIdsKey.set(key, hasher);
        }
        return hasher;
      };
      interface LoadedVolumeCandidate {
        readonly fmt: BookDownloadFormat;
        readonly planTotalVolumes: number;
        readonly vol: BookVolumePlan['volumes'][number];
        readonly volCached: CachedBookRenderManifest;
      }
      const volumeLoadTasks: Promise<LoadedVolumeCandidate | null>[] = [];
      if (pdfAvailable) {
        const formatPlanPairs: readonly [BookDownloadFormat, BookVolumePlan][] = [
          ['portrait-pdf', portraitPlans.complete],
          ['landscape-pdf', landscapePlans.complete],
        ];
        for (const [fmt, plan] of formatPlanPairs) {
          if (!plan.isMultiVolume) continue;
          for (const vol of plan.volumes) {
            volumeLoadTasks.push(
              (async () => {
                const volCached = await loadCachedRenderManifest(
                  serverPorts,
                  memberVolumeCacheKey(fmt, '', vol.volumeNumber),
                  headExistsCache
                );
                if (
                  !volCached ||
                  volCached.spec.edition !== 'public' ||
                  volCached.spec.includeLiving ||
                  volCached.spec.allowLivingPortraits ||
                  !volCached.interiorArtifactId ||
                  !volCached.coverArtifactId
                ) {
                  return null;
                }
                return { fmt, planTotalVolumes: plan.totalVolumes, vol, volCached };
              })()
            );
          }
        }
      }
      if (portraitPlans.complete.isMultiVolume) {
        for (const vol of portraitPlans.complete.volumes) {
          volumeLoadTasks.push(
            (async () => {
              const volCached = await loadCachedRenderManifest(
                serverPorts,
                memberVolumeCacheKey('epub', '', vol.volumeNumber),
                headExistsCache
              );
              if (
                !volCached ||
                volCached.renderer !== EPUB_IR_RENDERER_KIND ||
                volCached.spec.edition !== 'public' ||
                volCached.spec.includeLiving ||
                volCached.spec.allowLivingPortraits ||
                !volCached.epubArtifactId
              ) {
                return null;
              }
              return {
                fmt: 'epub' as const,
                planTotalVolumes: portraitPlans.complete.totalVolumes,
                vol,
                volCached,
              };
            })()
          );
        }
      }
      if (volumeLoadTasks.length > 0) {
        const loadedVolumes = await Promise.all(volumeLoadTasks);
        for (const candidate of loadedVolumes) {
          if (!candidate) continue;
          const { fmt, planTotalVolumes, vol, volCached } = candidate;
          if (fmt === 'epub' && volCached.epubArtifactId) {
            const isFinalVol = vol.volumeNumber === planTotalVolumes;
            const volHash = await getVolumeHasher(vol.personIds).computeExpectedHashForManifest({
              manifest: volCached,
              rendererKind: EPUB_IR_RENDERER_KIND,
              ...(isFinalVol ? { recipesDigest: epubRecipesDigest } : {}),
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
              total_volumes: planTotalVolumes,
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
          } else {
            const volHash = await getVolumeHasher(vol.personIds).computeExpectedHashForManifest({
              manifest: volCached,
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
              total_volumes: planTotalVolumes,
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
          }
        }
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
  };
}
