import type { ArchiveBundle, KinloomServerPluginContext } from '@kinloom/core';
import { base64UrlEncodeBytes } from '../../crypto.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import { mapPrivacyError, wrapBookRenderError } from './archiveReadiness.js';
import {
  buildPdfArtifactsPayload,
  type CachedBookRenderManifest,
  cachedArtifactIdsForHash,
  type NormalizedBookRenderSpec,
  type PdfArtifactsPayload,
  type SignedArtifactResult,
  saveCachedRenderManifest,
  storeSignedArtifact,
} from './artifactCache.js';
import { compileArchivalBook } from './compiler.js';
import { prepareBookMediaForServerRender } from './mediaHydration.js';
import { type BookPublishingRuntimeContext, parseReferenceYear } from './runtimeContext.js';
import type {
  BookBindingStyle,
  BookDownloadFormat,
  BookPaperStock,
  BookTrimPresetId,
  PdfRendererPort,
} from './types.js';

export interface PrepareAndCompileAdminBookParams {
  readonly runtime: BookPublishingRuntimeContext;
  readonly ctx: KinloomServerPluginContext;
  readonly ports: KinloomServerPorts;
  /** Raw (unfiltered) archive bundle; privacy gating is applied inside `compileArchivalBook`. */
  readonly rawBundle: ArchiveBundle;
  readonly nowIso: string;
  readonly nowMs: number;
  readonly options: {
    readonly title?: string | undefined;
    readonly subtitle?: string | undefined;
    readonly dedication?: string | undefined;
    readonly trimPreset: BookTrimPresetId;
    readonly binding: BookBindingStyle;
    readonly paperStock: BookPaperStock;
    readonly edition: 'public' | 'private';
    readonly includeLiving?: boolean | undefined;
    readonly allowLivingPortraits?: boolean | undefined;
    readonly acknowledgeReviewFlags?: boolean | undefined;
    readonly branchId?: string | undefined;
    readonly rootPersonId?: string | undefined;
    readonly proofMarks?: boolean | undefined;
  };
}

/**
 * Hydrates media for a raw (unfiltered) `ArchiveBundle`, compiles the archival book
 * (enforcing the living-person privacy gate inside `compileArchivalBook`), and maps
 * `BookPrivacyError` / `RangeError` failures to HTTP 422 responses via `mapPrivacyError`.
 */
export async function prepareAndCompileAdminBook(
  params: PrepareAndCompileAdminBookParams
): Promise<ReturnType<typeof compileArchivalBook>> {
  const { runtime, ctx, ports, rawBundle, nowIso, nowMs, options } = params;
  const { bundle, imageDimensionsByFile } = await prepareBookMediaForServerRender(runtime, {
    bundle: rawBundle,
    ctx,
    ports,
    nowMs,
    includeLiving: options.includeLiving,
    allowLivingPortraits: options.allowLivingPortraits,
    branchId: options.branchId,
  });

  try {
    return compileArchivalBook({
      bundle,
      siteConfig: ctx.siteConfig,
      options: {
        title: options.title,
        subtitle: options.subtitle,
        dedication: options.dedication,
        trimPreset: options.trimPreset,
        binding: options.binding,
        paperStock: options.paperStock,
        edition: options.edition,
        includeLiving: options.includeLiving,
        allowLivingPortraits: options.allowLivingPortraits,
        acknowledgeReviewFlags: options.acknowledgeReviewFlags,
        branchId: options.branchId,
        rootPersonId: options.rootPersonId,
        proofMarks: options.proofMarks,
        mediaBaseUrl: ctx.url.origin,
        imageDimensionsByFile,
        generatedAtIso: nowIso,
        referenceYear: parseReferenceYear(nowIso),
      },
    });
  } catch (err) {
    mapPrivacyError(err);
  }
}

export interface RenderStoreAndCacheBookPdfsParams {
  readonly runtime: BookPublishingRuntimeContext;
  readonly ctx: KinloomServerPluginContext;
  readonly ports: KinloomServerPorts;
  readonly pdfRenderer: PdfRendererPort;
  readonly compiled: ReturnType<typeof compileArchivalBook>;
  readonly contentHash: string;
  readonly nowIso: string;
  readonly nowMs: number;
  readonly format: BookDownloadFormat;
  readonly spec: NormalizedBookRenderSpec;
  readonly updateLatestPointer?: boolean | undefined;
  readonly extraManifestKeys?: readonly string[] | undefined;
  readonly includeInlineBase64?: boolean | undefined;
  readonly interiorErrorAction?: string | undefined;
  readonly coverErrorAction?: string | undefined;
  readonly volumeTitle?: string | undefined;
  readonly onInteriorHeartbeat?: (() => void) | undefined;
  readonly heartbeatIntervalMs?: number | undefined;
  readonly onBeforeRenderCover?: (() => void) | undefined;
  readonly onBeforeSaveManifest?: (() => void) | undefined;
}

export interface RenderStoreAndCacheBookPdfsResult {
  readonly interiorPdf: Uint8Array;
  readonly coverPdf: Uint8Array;
  readonly manifest: CachedBookRenderManifest;
  readonly artifacts: PdfArtifactsPayload;
}

/**
 * Renders interior and cover PDFs from an already privacy-gated compiled book, stores
 * signed artifacts in `mediaStore`, persists the version-1 `CachedBookRenderManifest`
 * (plus any `extraManifestKeys`), and returns the rendered buffers and response payload.
 */
export async function renderStoreAndCacheBookPdfs(
  params: RenderStoreAndCacheBookPdfsParams
): Promise<RenderStoreAndCacheBookPdfsResult> {
  const {
    runtime,
    ctx,
    ports,
    pdfRenderer,
    compiled,
    contentHash,
    nowIso,
    nowMs,
    format,
    spec,
    updateLatestPointer,
    extraManifestKeys,
    includeInlineBase64,
    interiorErrorAction,
    coverErrorAction,
    volumeTitle,
    onInteriorHeartbeat,
    heartbeatIntervalMs,
    onBeforeRenderCover,
    onBeforeSaveManifest,
  } = params;

  const pageCount = compiled.report.counts.finalPageCount;
  const { interiorArtifactId, coverArtifactId } = cachedArtifactIdsForHash(contentHash);

  let interiorPdf: Uint8Array;
  let interiorArtifact: SignedArtifactResult;
  const heartbeatTimer = onInteriorHeartbeat
    ? setInterval(onInteriorHeartbeat, heartbeatIntervalMs ?? 4000)
    : null;
  try {
    interiorPdf = await pdfRenderer.renderInterior(compiled);
    interiorArtifact = await storeSignedArtifact(runtime, {
      ctx,
      ports,
      bytes: interiorPdf,
      fileName: 'kinloom-book-interior.pdf',
      nowMs,
      artifactId: interiorArtifactId,
    });
  } catch (err) {
    throw wrapBookRenderError(
      interiorErrorAction ?? 'rendering the book interior PDF',
      err,
      pageCount,
      volumeTitle
    );
  } finally {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
    }
  }

  onBeforeRenderCover?.();

  let coverPdf: Uint8Array;
  let coverArtifact: SignedArtifactResult;
  try {
    coverPdf = await pdfRenderer.renderCover(compiled, compiled.report.coverDimensions);
    coverArtifact = await storeSignedArtifact(runtime, {
      ctx,
      ports,
      bytes: coverPdf,
      fileName: 'kinloom-book-cover.pdf',
      nowMs,
      artifactId: coverArtifactId,
    });
  } catch (err) {
    throw wrapBookRenderError(
      coverErrorAction ?? 'rendering the book cover PDF',
      err,
      pageCount,
      volumeTitle
    );
  }

  onBeforeSaveManifest?.();

  const interiorBytes = interiorPdf.byteLength;
  const coverBytes = coverPdf.byteLength;
  const manifest: CachedBookRenderManifest = {
    version: 1,
    contentHash,
    contentHashVersion: 2,
    compiledAt: nowIso,
    renderer: pdfRenderer.adapterKind,
    format,
    spec,
    report: compiled.report,
    interiorArtifactId,
    coverArtifactId,
    interiorBytes,
    coverBytes,
  };
  await saveCachedRenderManifest(ports, manifest, {
    updateLatestPointer,
    extraKeys: extraManifestKeys,
  });

  const artifacts = buildPdfArtifactsPayload({
    interiorArtifact,
    coverArtifact,
    interiorBytes,
    coverBytes,
    inlineBase64: includeInlineBase64
      ? {
          interior_pdf_base64: base64UrlEncodeBytes(interiorPdf),
          cover_pdf_base64: base64UrlEncodeBytes(coverPdf),
        }
      : undefined,
  });

  return {
    interiorPdf,
    coverPdf,
    manifest,
    artifacts,
  };
}
