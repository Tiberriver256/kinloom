import type {
  ArchiveBundle,
  BookIntermediateRepresentation,
  KinloomServerPluginContext,
} from '@kinloom/core';
import { sha256Hex } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import { MAX_COOKBOOK_RECIPES } from '../recipes/cookbookExporter.js';
import { isMissingRecipesTableError } from '../recipes/runtimeContext.js';
import { RECIPES_DATABASE_NAMESPACE, RECIPES_PLUGIN_ID, type RecipeRecord } from '../recipes/schemas.js';
import { SqlRecipesRepository } from '../recipes/sqlRecipesRepository.js';
import {
  buildEpubBuildReportFromIr,
  buildPublicRedactedArchiveForReadiness,
  wrapBookRenderError,
} from './archiveReadiness.js';
import {
  artifactMediaKey,
  type CachedBookRenderManifest,
  cachedEpubArtifactIdForHash,
  cacheManifestKey,
  computeBookContentHash,
  EPUB_IR_RENDERER_KIND,
  loadCachedRenderManifest,
  memberFormatCacheKey,
  memberVolumeCacheKey,
  type NormalizedBookRenderSpec,
  signExistingArtifactToken,
  storeSignedArtifact,
} from './artifactCache.js';
import { compileBookIr } from './bookIrCompiler.js';
import {
  buildFallbackEpubCoverPngAsync,
  buildShelfCoverSvg,
  type EpubResolvedMediaAsset,
  emitEpubFromBookIrAsync,
} from './epubFromIr.js';
import type { MemberCompileProgressEvent } from './httpRouteSchemas.js';
import {
  EPUB_COVER_HEIGHT_PX,
  EPUB_COVER_WIDTH_PX,
  hasMutableArchiveMediaPaths,
  hydrateBookMediaForEpub,
  probeArchiveMediaBytes,
  rasterizeEpubCoverWithTimeout,
  readCachedArchiveMediaBytes,
} from './mediaHydration.js';
import { loadEffectiveConfigAndSecrets } from './pluginSettings.js';
import { type BookPublishingRuntimeContext, parseReferenceYear } from './runtimeContext.js';
import { BOOK_PUBLISHING_ARTIFACTS_ROUTE } from './types.js';
import { type BookVolumePlan, filterBundleForBookVolume, planArchivalBookVolumes } from './volumePlanner.js';

export interface MemberCompileEpubParams {
  readonly runtime: BookPublishingRuntimeContext;
  readonly ctx: KinloomServerPluginContext;
  readonly serverPorts: KinloomServerPorts;
  readonly rawBundle: ArchiveBundle;
  readonly nowIso: string;
  readonly nowMs: number;
  readonly normalizedSpec: NormalizedBookRenderSpec;
  readonly requestedVolumeNumber?: number | undefined;
  readonly emitProgress?: ((evt: MemberCompileProgressEvent) => void) | undefined;
}

export interface LoadedBookHeirloomRecipes {
  readonly recipes: readonly RecipeRecord[] | undefined;
  readonly recipesDigest: string | undefined;
}

export async function loadHeirloomRecipesForBook(
  serverPorts: KinloomServerPorts,
  includeHeirloomRecipes: boolean
): Promise<LoadedBookHeirloomRecipes> {
  if (!includeHeirloomRecipes) {
    return { recipes: undefined, recipesDigest: undefined };
  }
  let collected: RecipeRecord[] = [];
  if (serverPorts.pluginDatabaseFactory) {
    try {
      const recipesRepo = new SqlRecipesRepository(
        serverPorts.pluginDatabaseFactory.forPlugin(RECIPES_PLUGIN_ID, RECIPES_DATABASE_NAMESPACE)
      );
      let offset = 0;
      while (collected.length < MAX_COOKBOOK_RECIPES) {
        const limit = Math.min(100, MAX_COOKBOOK_RECIPES - collected.length);
        const page = await recipesRepo.listRecipes({
          sort: 'alpha',
          limit,
          offset,
          include_facets: false,
        });
        for (const item of page.items) {
          collected.push(item.recipe);
        }
        offset += page.items.length;
        if (page.items.length < limit || offset >= page.total) {
          break;
        }
      }
    } catch (err) {
      if (!isMissingRecipesTableError(err)) {
        throw err;
      }
      collected = [];
    }
  }
  const digestPayload = JSON.stringify({
    includeHeirloomRecipes: true,
    recipes: collected.map((r) => ({
      id: r.id,
      version: r.version,
      updated_at: r.updated_at,
      deleted_at: r.deleted_at,
    })),
  });
  const recipesDigest = await sha256Hex(new TextEncoder().encode(digestPayload));
  return {
    recipes: collected.length > 0 ? collected : undefined,
    recipesDigest,
  };
}

export async function runMemberEpubCompile(
  params: MemberCompileEpubParams
): Promise<Record<string, unknown>> {
  const {
    runtime,
    ctx,
    serverPorts,
    rawBundle,
    nowIso,
    nowMs,
    normalizedSpec,
    requestedVolumeNumber,
    emitProgress,
  } = params;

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
  const requestedEpubVolumeNumber = requestedVolumeNumber ?? queryVolumeNumber;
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
  const { config: effectiveBookConfig } = await loadEffectiveConfigAndSecrets(runtime, serverPorts);
  const { recipes: heirloomRecipes, recipesDigest } = await loadHeirloomRecipesForBook(
    serverPorts,
    effectiveBookConfig.includeHeirloomRecipes
  );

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

  if (cachedEpubMediaBytes === null && !hasMutableArchiveMediaPaths(epubRedactedBundle, ctx.url.origin)) {
    if (requestedEpubVolumeNumber === undefined || requestedEpubVolumeNumber === 1) {
      const singleEpubHash = await computeBookContentHash({
        bundle: rawBundle,
        siteConfig: ctx.siteConfig,
        spec: normalizedSpec,
        rendererKind: EPUB_IR_RENDERER_KIND,
        recipesDigest,
      });
      const singleCachedEpub = await loadCachedRenderManifest(serverPorts, cacheManifestKey(singleEpubHash));
      if (singleCachedEpub && singleCachedEpub.spec.volumeNumber === undefined) {
        const cachedPayload = await trySignCachedEpubResponse(singleCachedEpub, singleEpubHash, undefined, 1);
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
        const fallbackIsFinalVolume = fallbackSelected.volumeNumber === unprobedEpubPlan.totalVolumes;
        const fallbackHash = await computeBookContentHash({
          bundle: fallbackBundle,
          siteConfig: ctx.siteConfig,
          spec: fallbackSpec,
          rendererKind: EPUB_IR_RENDERER_KIND,
          ...(fallbackIsFinalVolume ? { recipesDigest } : {}),
        });
        const fallbackCached = await loadCachedRenderManifest(serverPorts, cacheManifestKey(fallbackHash));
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
    (requestedEpubVolumeNumber < 1 || requestedEpubVolumeNumber > Math.max(1, epubVolumePlan.totalVolumes))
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
  const isFinalEpubVolume =
    !selectedEpubVolume || selectedEpubVolume.volumeNumber === epubVolumePlan.totalVolumes;

  const epubContentHash = await computeBookContentHash({
    bundle: targetEpubBundle,
    siteConfig: ctx.siteConfig,
    spec: effectiveEpubSpec,
    rendererKind: EPUB_IR_RENDERER_KIND,
    ...(isFinalEpubVolume ? { recipesDigest } : {}),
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
        ...(heirloomRecipes && isFinalEpubVolume
          ? {
              recipes: heirloomRecipes,
              includeRecipesChapter: true,
              recipePrivacyPeople: rawBundle.people,
            }
          : { includeRecipesChapter: false }),
      },
    });
    const personVolumeMap: Record<string, number> | undefined = selectedEpubVolume
      ? Object.fromEntries(
          epubVolumePlan.volumes.flatMap((vol) => vol.personIds.map((pid) => [pid, vol.volumeNumber]))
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
        coverPngBytes ?? (await buildFallbackEpubCoverPngAsync(EPUB_COVER_WIDTH_PX, EPUB_COVER_HEIGHT_PX)),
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
  const epubArtifactId = cachedEpubArtifactIdForHash(epubContentHash, selectedEpubVolume?.volumeNumber);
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
    contentHashVersion: 2,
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
