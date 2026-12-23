import type { ArchiveBundle, KinloomServerPluginContext } from '@kinloom/core';
import { sha256Hex } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import { buildPublicRedactedArchiveForReadiness, wrapBookRenderError } from './archiveReadiness.js';
import {
  artifactMediaKey,
  type CachedBookRenderManifest,
  cachedArtifactIdsForHash,
  cacheManifestKey,
  computeBookContentHash,
  loadCachedRenderManifest,
  memberFormatCacheKey,
  memberVolumeCacheKey,
  type NormalizedBookRenderSpec,
  type SignedArtifactResult,
  saveCachedRenderManifest,
  signExistingArtifactToken,
  storeSignedArtifact,
} from './artifactCache.js';
import { compileArchivalBook } from './compiler.js';
import type { MemberCompileProgressEvent } from './httpRouteSchemas.js';
import {
  hasMutableArchiveMediaPaths,
  prepareBookMediaForServerRender,
  probeArchiveMediaBytes,
  readCachedArchiveMediaBytes,
} from './mediaHydration.js';
import {
  type BookPublishingRuntimeConfig,
  type BookPublishingRuntimeContext,
  type BookPublishingSecrets,
  parseReferenceYear,
} from './runtimeContext.js';
import { BOOK_PUBLISHING_ARTIFACTS_ROUTE, type BookDownloadFormat } from './types.js';
import { type BookVolumePlan, filterBundleForBookVolume, planArchivalBookVolumes } from './volumePlanner.js';

export interface MemberCompilePdfParams {
  readonly runtime: BookPublishingRuntimeContext;
  readonly ctx: KinloomServerPluginContext;
  readonly serverPorts: KinloomServerPorts;
  readonly config: BookPublishingRuntimeConfig;
  readonly secrets: BookPublishingSecrets;
  readonly rawBundle: ArchiveBundle;
  readonly nowIso: string;
  readonly nowMs: number;
  readonly normalizedSpec: NormalizedBookRenderSpec;
  readonly effectiveFormat: BookDownloadFormat;
  readonly requestedVolumeNumber?: number | undefined;
  readonly emitProgress?: ((evt: MemberCompileProgressEvent) => void) | undefined;
}

export async function runMemberPdfCompile(params: MemberCompilePdfParams): Promise<Record<string, unknown>> {
  const {
    runtime,
    ctx,
    serverPorts,
    config,
    secrets,
    rawBundle,
    nowIso,
    nowMs,
    normalizedSpec,
    effectiveFormat,
    requestedVolumeNumber,
    emitProgress,
  } = params;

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

  if (cachedMediaBytes === null && !hasMutableArchiveMediaPaths(publicRedactedBundle, ctx.url.origin)) {
    if (requestedVolumeNumber === undefined || requestedVolumeNumber === 1) {
      const singleVolumeHash = await computeBookContentHash({
        bundle: rawBundle,
        siteConfig: ctx.siteConfig,
        spec: normalizedSpec,
        rendererKind: activePdfRenderer.adapterKind,
      });
      const singleCached = await loadCachedRenderManifest(serverPorts, cacheManifestKey(singleVolumeHash));
      if (singleCached && singleCached.spec.volumeNumber === undefined) {
        const cachedPayload = await trySignCachedPdfResponse(singleCached, singleVolumeHash, undefined, 1);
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
        const fallbackCached = await loadCachedRenderManifest(serverPorts, cacheManifestKey(fallbackHash));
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
  const editionLabel = effectiveFormat === 'portrait-pdf' ? 'Portrait Print PDF' : 'Landscape Monograph PDF';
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
    throw wrapBookRenderError('rendering the wrap-around cover PDF', err, pageCount, selectedVolume?.title);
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
    contentHashVersion: 2,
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
}
