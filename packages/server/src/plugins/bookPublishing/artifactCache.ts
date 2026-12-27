import type { KinloomServerPluginContext } from '@kinloom/core';
import {
  base64UrlDecodeString,
  base64UrlEncodeString,
  hmacSignBase64Url,
  hmacVerifyBase64Url,
  randomBase64Url,
  sha256Hex,
} from '../../crypto.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import type { BookPublishingRuntimeConfig, BookPublishingRuntimeContext } from './runtimeContext.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_ROUTE,
  type BookBindingStyle,
  type BookBuildReport,
  type BookDownloadFormat,
  type BookPaperStock,
  type BookTrimPresetId,
} from './types.js';

const ARTIFACT_MEDIA_PREFIX = 'plugins/book-publishing/';
export const BOOK_RENDER_CACHE_PREFIX = 'plugins/book-publishing/cache/';
export const BOOK_RENDER_CACHE_LATEST_KEY = `${BOOK_RENDER_CACHE_PREFIX}latest.json`;
export const BOOK_MEDIA_BYTES_CACHE_LATEST_KEY = `${BOOK_RENDER_CACHE_PREFIX}media-bytes-latest.json`;
const BOOK_RENDER_CACHE_SCHEMA_V1 = 'kinloom-book-render-cache-v1';
const BOOK_RENDER_CACHE_SCHEMA_V2 = 'kinloom-book-render-cache-v2';
const SAFE_ARTIFACT_ID_PATTERN = /^[a-zA-Z0-9_-]{8,80}$/;
export const EPUB_IR_RENDERER_KIND = 'kinloom-epub3-ir-v2';

export interface NormalizedBookRenderSpec {
  readonly title: string;
  readonly subtitle: string;
  readonly dedication: string;
  readonly trimPreset: BookTrimPresetId;
  readonly binding: BookBindingStyle;
  readonly paperStock: BookPaperStock;
  readonly edition: 'public' | 'private';
  readonly includeLiving: boolean;
  readonly allowLivingPortraits: boolean;
  readonly branchId: string;
  readonly rootPersonId: string;
  readonly proofMarks: boolean;
  readonly volumeNumber?: number | undefined;
}

export interface CachedBookRenderManifest {
  readonly version: 1;
  readonly contentHash: string;
  readonly contentHashVersion?: 1 | 2 | undefined;
  readonly compiledAt: string;
  readonly renderer: string;
  readonly spec: NormalizedBookRenderSpec;
  readonly report: BookBuildReport;
  readonly interiorArtifactId: string;
  readonly coverArtifactId: string;
  readonly interiorBytes: number;
  readonly coverBytes: number;
  readonly format?: BookDownloadFormat | undefined;
  readonly epubArtifactId?: string | undefined;
  readonly epubBytes?: number | undefined;
}

export interface SignedArtifactResult {
  readonly artifactId: string;
  readonly token: string;
  readonly expiresAtIso: string;
}

export interface PdfArtifactsPayload {
  readonly interior_pdf_url: string;
  readonly cover_pdf_url: string;
  readonly interior_bytes: number;
  readonly cover_bytes: number;
  readonly expires_at: string;
  readonly interior_pdf_base64?: string | undefined;
  readonly cover_pdf_base64?: string | undefined;
}

interface ArtifactTokenPayload {
  readonly aid: string;
  readonly exp: number;
  readonly fn: string;
}

export function sanitizeBookArtifactFilename(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 96);
  if (!cleaned) {
    return 'kinloom-book.pdf';
  }
  if (cleaned.endsWith('.pdf') || cleaned.endsWith('.epub') || cleaned.endsWith('.zip')) {
    return cleaned;
  }
  return `${cleaned}.pdf`;
}

export const sanitizePdfFilename = sanitizeBookArtifactFilename;

const EPUB_ARTIFACT_ID_PATTERN = /_epub(?:_v\d+)?$/;
const ZIP_ARTIFACT_ID_PATTERN = /_(?:epub_bundle|zip)$/;

export function isEpubArtifactId(artifactId: string): boolean {
  return EPUB_ARTIFACT_ID_PATTERN.test(artifactId);
}

export function isZipArtifactId(artifactId: string): boolean {
  return ZIP_ARTIFACT_ID_PATTERN.test(artifactId);
}

export function artifactMediaKey(artifactId: string): string {
  const ext = isZipArtifactId(artifactId) ? '.zip' : isEpubArtifactId(artifactId) ? '.epub' : '.pdf';
  return `${ARTIFACT_MEDIA_PREFIX}${artifactId}${ext}`;
}

export function cacheManifestKey(contentHash: string): string {
  return `${BOOK_RENDER_CACHE_PREFIX}${contentHash}.json`;
}

export function cachedArtifactIdsForHash(contentHash: string): {
  readonly interiorArtifactId: string;
  readonly coverArtifactId: string;
  readonly epubArtifactId: string;
  readonly epubBundleArtifactId: string;
} {
  const shortHash = contentHash.slice(0, 24);
  return {
    interiorArtifactId: `cache_${shortHash}_interior`,
    coverArtifactId: `cache_${shortHash}_cover`,
    epubArtifactId: `cache_${shortHash}_epub`,
    epubBundleArtifactId: `cache_${shortHash}_epub_bundle`,
  };
}

export function cachedEpubArtifactIdForHash(contentHash: string, volumeNumber?: number): string {
  const shortHash = contentHash.slice(0, 24);
  if (typeof volumeNumber === 'number' && Number.isInteger(volumeNumber) && volumeNumber >= 1) {
    return `cache_${shortHash}_epub_v${volumeNumber}`;
  }
  return `cache_${shortHash}_epub`;
}

export function memberFormatCacheKey(format: BookDownloadFormat): string {
  return `${BOOK_RENDER_CACHE_PREFIX}member_${format}.json`;
}

export function memberVolumeCacheKey(
  format: BookDownloadFormat,
  branchId: string,
  volumeNumber: number
): string {
  const safeBranch = branchId ? branchId.replace(/[^a-zA-Z0-9_-]/g, '_') : 'all';
  return `${BOOK_RENDER_CACHE_PREFIX}member-volume-${format}-${safeBranch}-v${volumeNumber}.json`;
}

export function isPortraitTrimPreset(trimPreset: BookTrimPresetId): boolean {
  return trimPreset === 'quarto-8.5x11' || trimPreset === 'trade-6x9';
}

export function inferDownloadFormatFromTrimPreset(trimPreset: BookTrimPresetId): BookDownloadFormat {
  return isPortraitTrimPreset(trimPreset) ? 'portrait-pdf' : 'landscape-pdf';
}

export function resolveMemberTrimPresetForFormat(
  format: BookDownloadFormat | undefined,
  explicitTrimPreset: BookTrimPresetId | undefined,
  fallbackTrimPreset: BookTrimPresetId
): BookTrimPresetId {
  if (format === 'portrait-pdf') {
    return explicitTrimPreset && isPortraitTrimPreset(explicitTrimPreset)
      ? explicitTrimPreset
      : 'quarto-8.5x11';
  }
  if (format === 'landscape-pdf') {
    return explicitTrimPreset && !isPortraitTrimPreset(explicitTrimPreset)
      ? explicitTrimPreset
      : 'us-letter-landscape';
  }
  if (format === 'epub') return 'quarto-8.5x11';
  return explicitTrimPreset ?? fallbackTrimPreset;
}

export function normalizeBookRenderSpec(
  input: {
    readonly title?: string | undefined;
    readonly subtitle?: string | undefined;
    readonly dedication?: string | undefined;
    readonly trimPreset?: BookTrimPresetId | undefined;
    readonly binding?: BookBindingStyle | undefined;
    readonly paperStock?: BookPaperStock | undefined;
    readonly edition?: 'public' | 'private' | undefined;
    readonly includeLiving?: boolean | undefined;
    readonly allowLivingPortraits?: boolean | undefined;
    readonly branchId?: string | undefined;
    readonly rootPersonId?: string | undefined;
    readonly proofMarks?: boolean | undefined;
  },
  config: BookPublishingRuntimeConfig
): NormalizedBookRenderSpec {
  const edition = input.edition ?? 'public';
  return {
    title: input.title?.trim() ?? '',
    subtitle: input.subtitle?.trim() ?? '',
    dedication: input.dedication?.trim() ?? '',
    trimPreset: input.trimPreset ?? config.defaultTrimPreset,
    binding: input.binding ?? config.defaultBinding,
    paperStock: input.paperStock ?? config.defaultPaperStock,
    edition,
    includeLiving: edition === 'private' ? input.includeLiving === true : false,
    allowLivingPortraits: input.allowLivingPortraits === true,
    branchId: input.branchId?.trim() ?? '',
    rootPersonId: input.rootPersonId?.trim() ?? '',
    proofMarks: input.proofMarks === true,
  };
}

export interface BookContentHashBundle {
  readonly people: readonly unknown[];
  readonly events: readonly unknown[];
  readonly places: readonly unknown[];
  readonly sources: readonly unknown[];
  readonly kinship: readonly unknown[];
  readonly media?: readonly unknown[] | undefined;
  readonly narratives?: readonly unknown[] | undefined;
}

export interface BookContentHashSiteConfig {
  readonly site: {
    readonly title: string;
    readonly familyName: string;
    readonly description?: string | undefined;
  };
  readonly branches: readonly { readonly id: string; readonly label: string }[];
}

export type ComputeBookContentHashParams = (
  | {
      readonly bundle: BookContentHashBundle;
      readonly archiveDigest?: undefined;
    }
  | {
      readonly bundle?: BookContentHashBundle | undefined;
      readonly archiveDigest: string;
    }
) & {
  readonly siteConfig: BookContentHashSiteConfig;
  readonly spec: NormalizedBookRenderSpec;
  readonly rendererKind: string;
  readonly recipesDigest?: string | undefined;
};

export type ComputeLegacyBookContentHashV1Params = (
  | {
      readonly bundle: BookContentHashBundle;
      readonly serializedArchiveJson?: undefined;
    }
  | {
      readonly bundle?: BookContentHashBundle | undefined;
      readonly serializedArchiveJson: string;
    }
) & {
  readonly siteConfig: BookContentHashSiteConfig;
  readonly spec: NormalizedBookRenderSpec;
  readonly rendererKind: string;
};

export type ArtifactHeadExistsCache = Map<string, boolean>;

export function isV2ContentHashManifest(manifest: CachedBookRenderManifest): boolean {
  return manifest.contentHashVersion === 2;
}

export function serializeArchiveBundleForHash(bundle: BookContentHashBundle): string {
  return JSON.stringify({
    people: bundle.people,
    events: bundle.events,
    places: bundle.places,
    sources: bundle.sources,
    kinship: bundle.kinship,
    media: bundle.media ?? [],
    narratives: bundle.narratives ?? [],
  });
}

export async function computeArchiveBundleDigest(bundle: BookContentHashBundle): Promise<string> {
  return sha256Hex(new TextEncoder().encode(serializeArchiveBundleForHash(bundle)));
}

export async function computeBookContentHash(params: ComputeBookContentHashParams): Promise<string> {
  const archiveDigest =
    params.archiveDigest !== undefined
      ? params.archiveDigest
      : await computeArchiveBundleDigest(params.bundle);
  const payload = {
    schema: BOOK_RENDER_CACHE_SCHEMA_V2,
    serverVersion: KINLOOM_SERVER_VERSION,
    renderer: params.rendererKind,
    site: {
      title: params.siteConfig.site.title,
      familyName: params.siteConfig.site.familyName,
      description: params.siteConfig.site.description ?? '',
      branches: params.siteConfig.branches.map((b) => ({ id: b.id, label: b.label })),
    },
    spec: params.spec,
    archiveDigest,
    ...(params.recipesDigest !== undefined ? { recipesDigest: params.recipesDigest } : {}),
  };
  return sha256Hex(new TextEncoder().encode(JSON.stringify(payload)));
}

export async function computeLegacyBookContentHashV1(
  params: ComputeLegacyBookContentHashV1Params
): Promise<string> {
  const serializedArchiveJson =
    params.serializedArchiveJson !== undefined
      ? params.serializedArchiveJson
      : serializeArchiveBundleForHash(params.bundle);
  const metadataJson = JSON.stringify({
    schema: BOOK_RENDER_CACHE_SCHEMA_V1,
    serverVersion: KINLOOM_SERVER_VERSION,
    renderer: params.rendererKind,
    site: {
      title: params.siteConfig.site.title,
      familyName: params.siteConfig.site.familyName,
      description: params.siteConfig.site.description ?? '',
      branches: params.siteConfig.branches.map((b) => ({ id: b.id, label: b.label })),
    },
    spec: params.spec,
  });
  const legacyPayloadJson = `${metadataJson.slice(0, -1)},"archive":${serializedArchiveJson}}`;
  return sha256Hex(new TextEncoder().encode(legacyPayloadJson));
}

export async function signExistingArtifactToken(
  runtime: BookPublishingRuntimeContext,
  params: {
    readonly ctx: KinloomServerPluginContext;
    readonly artifactId: string;
    readonly fileName: string;
    readonly nowMs: number;
  }
): Promise<SignedArtifactResult> {
  const expiresAtMs = params.nowMs + runtime.artifactTokenTtlSeconds * 1000;
  const safeFileName = sanitizePdfFilename(params.fileName);
  const payloadJson = JSON.stringify({
    aid: params.artifactId,
    exp: expiresAtMs,
    fn: safeFileName,
  } satisfies ArtifactTokenPayload);
  const payloadB64 = base64UrlEncodeString(payloadJson);
  const signingKey = await runtime.resolveArtifactSigningSecret(params.ctx);
  const sig = await hmacSignBase64Url(signingKey, payloadB64);
  return {
    artifactId: params.artifactId,
    token: `${payloadB64}.${sig}`,
    expiresAtIso: new Date(expiresAtMs).toISOString(),
  };
}

export function buildPdfArtifactsPayload(params: {
  readonly interiorArtifact: SignedArtifactResult;
  readonly coverArtifact: SignedArtifactResult;
  readonly interiorBytes: number;
  readonly coverBytes: number;
  readonly inlineBase64?:
    | { readonly interior_pdf_base64: string; readonly cover_pdf_base64: string }
    | undefined;
}): PdfArtifactsPayload {
  return {
    interior_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${params.interiorArtifact.token}`,
    cover_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${params.coverArtifact.token}`,
    interior_bytes: params.interiorBytes,
    cover_bytes: params.coverBytes,
    expires_at: params.interiorArtifact.expiresAtIso,
    ...(params.inlineBase64 ?? {}),
  };
}

export async function signCachedPdfArtifacts(
  runtime: BookPublishingRuntimeContext,
  params: {
    readonly ctx: KinloomServerPluginContext;
    readonly manifest: Pick<
      CachedBookRenderManifest,
      'interiorArtifactId' | 'coverArtifactId' | 'interiorBytes' | 'coverBytes'
    >;
    readonly nowMs: number;
    readonly interiorFileName?: string | undefined;
    readonly coverFileName?: string | undefined;
    readonly inlineBase64?:
      | { readonly interior_pdf_base64: string; readonly cover_pdf_base64: string }
      | undefined;
  }
): Promise<PdfArtifactsPayload> {
  const [interiorArtifact, coverArtifact] = await Promise.all([
    signExistingArtifactToken(runtime, {
      ctx: params.ctx,
      artifactId: params.manifest.interiorArtifactId,
      fileName: params.interiorFileName ?? 'kinloom-book-interior.pdf',
      nowMs: params.nowMs,
    }),
    signExistingArtifactToken(runtime, {
      ctx: params.ctx,
      artifactId: params.manifest.coverArtifactId,
      fileName: params.coverFileName ?? 'kinloom-book-cover.pdf',
      nowMs: params.nowMs,
    }),
  ]);
  return buildPdfArtifactsPayload({
    interiorArtifact,
    coverArtifact,
    interiorBytes: params.manifest.interiorBytes,
    coverBytes: params.manifest.coverBytes,
    inlineBase64: params.inlineBase64,
  });
}

export async function storeSignedArtifact(
  runtime: BookPublishingRuntimeContext,
  params: {
    readonly ctx: KinloomServerPluginContext;
    readonly ports: KinloomServerPorts;
    readonly bytes: Uint8Array;
    readonly fileName: string;
    readonly nowMs: number;
    readonly artifactId?: string | undefined;
  }
): Promise<SignedArtifactResult> {
  const artifactId = params.artifactId ?? `art_${randomBase64Url(12)}`;
  const sha256 = await sha256Hex(params.bytes);
  const arrayBuffer =
    params.bytes.byteOffset === 0 && params.bytes.byteLength === params.bytes.buffer.byteLength
      ? (params.bytes.buffer as ArrayBuffer)
      : params.bytes.slice().buffer;

  const contentType = params.fileName.endsWith('.zip')
    ? 'application/zip'
    : params.fileName.endsWith('.epub')
      ? 'application/epub+zip'
      : 'application/pdf';
  await params.ports.mediaStore.put({
    key: artifactMediaKey(artifactId),
    body: arrayBuffer,
    contentType,
    sha256,
  });

  return signExistingArtifactToken(runtime, {
    ctx: params.ctx,
    artifactId,
    fileName: params.fileName,
    nowMs: params.nowMs,
  });
}

async function checkArtifactExists(
  ports: KinloomServerPorts,
  artifactId: string,
  headExistsCache?: ArtifactHeadExistsCache
): Promise<boolean> {
  const cached = headExistsCache?.get(artifactId);
  if (cached !== undefined) {
    return cached;
  }
  const headResult = await ports.mediaStore.head(artifactMediaKey(artifactId));
  headExistsCache?.set(artifactId, headResult.exists);
  return headResult.exists;
}

export async function loadCachedRenderManifest(
  ports: KinloomServerPorts,
  manifestKey: string,
  headExistsCache?: ArtifactHeadExistsCache
): Promise<CachedBookRenderManifest | null> {
  if (!ports.mediaStore || typeof ports.mediaStore.get !== 'function') {
    return null;
  }
  try {
    const obj = await ports.mediaStore.get(manifestKey);
    if (!obj) {
      return null;
    }
    const raw = (await new Response(obj.body).json()) as Partial<CachedBookRenderManifest> | null;
    const hasValidEpub =
      typeof raw?.epubArtifactId === 'string' && SAFE_ARTIFACT_ID_PATTERN.test(raw.epubArtifactId);
    const hasValidPdfs =
      typeof raw?.interiorArtifactId === 'string' &&
      typeof raw?.coverArtifactId === 'string' &&
      SAFE_ARTIFACT_ID_PATTERN.test(raw.interiorArtifactId) &&
      SAFE_ARTIFACT_ID_PATTERN.test(raw.coverArtifactId);
    const hasValidHashVersion =
      raw?.contentHashVersion === undefined || raw.contentHashVersion === 1 || raw.contentHashVersion === 2;
    if (
      raw?.version !== 1 ||
      !hasValidHashVersion ||
      typeof raw.contentHash !== 'string' ||
      typeof raw.compiledAt !== 'string' ||
      typeof raw.renderer !== 'string' ||
      (!hasValidPdfs && !hasValidEpub) ||
      !raw.spec ||
      !raw.report
    ) {
      return null;
    }
    if (hasValidEpub && !hasValidPdfs && raw.epubArtifactId) {
      const epubExists = await checkArtifactExists(ports, raw.epubArtifactId, headExistsCache);
      if (!epubExists) {
        return null;
      }
    } else if (hasValidPdfs && raw.interiorArtifactId && raw.coverArtifactId) {
      const [intExists, covExists] = await Promise.all([
        checkArtifactExists(ports, raw.interiorArtifactId, headExistsCache),
        checkArtifactExists(ports, raw.coverArtifactId, headExistsCache),
      ]);
      if (!intExists || !covExists) {
        return null;
      }
    }
    return raw as CachedBookRenderManifest;
  } catch {
    return null;
  }
}

export async function saveCachedRenderManifest(
  ports: KinloomServerPorts,
  manifest: CachedBookRenderManifest,
  saveOptions?: {
    readonly updateLatestPointer?: boolean | undefined;
    readonly extraKeys?: readonly string[] | undefined;
  }
): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(manifest));
  const sha256 = await sha256Hex(bytes);
  const keys = [cacheManifestKey(manifest.contentHash)];
  if (saveOptions?.updateLatestPointer !== false) {
    keys.push(BOOK_RENDER_CACHE_LATEST_KEY);
  }
  if (saveOptions?.extraKeys) {
    for (const extraKey of saveOptions.extraKeys) {
      if (extraKey && !keys.includes(extraKey)) {
        keys.push(extraKey);
      }
    }
  }
  await Promise.all(
    keys.map((key) =>
      ports.mediaStore.put({
        key,
        body: new Uint8Array(bytes).buffer,
        contentType: 'application/json',
        sha256,
      })
    )
  );
}

export async function verifyArtifactToken(
  runtime: BookPublishingRuntimeContext,
  ctx: KinloomServerPluginContext,
  ports: KinloomServerPorts,
  token: string,
  nowMs: number
): Promise<{ readonly artifactId: string; readonly fileName: string } | null> {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) {
    return null;
  }
  const signingKey = await runtime.resolveArtifactSigningSecret(ctx);
  const valid = await hmacVerifyBase64Url(signingKey, payloadB64, sig);
  if (!valid) {
    return null;
  }
  const decoded = base64UrlDecodeString(payloadB64);
  if (!decoded) {
    return null;
  }
  let parsed: ArtifactTokenPayload;
  try {
    const raw: unknown = JSON.parse(decoded);
    if (
      typeof raw !== 'object' ||
      raw === null ||
      typeof (raw as Record<string, unknown>)['aid'] !== 'string' ||
      typeof (raw as Record<string, unknown>)['exp'] !== 'number'
    ) {
      return null;
    }
    const rawRec = raw as Record<string, unknown>;
    const aid = rawRec['aid'] as string;
    if (!SAFE_ARTIFACT_ID_PATTERN.test(aid)) {
      return null;
    }
    parsed = {
      aid,
      exp: rawRec['exp'] as number,
      fn: typeof rawRec['fn'] === 'string' ? sanitizePdfFilename(rawRec['fn']) : 'kinloom-book.pdf',
    };
  } catch {
    return null;
  }
  if (nowMs > parsed.exp) {
    if (!parsed.aid.startsWith('cache_') && typeof ports.mediaStore.delete === 'function') {
      try {
        await ports.mediaStore.delete(artifactMediaKey(parsed.aid));
      } catch {
        // Best-effort cleanup of expired ephemeral artifacts (never delete content-hashed cache PDFs).
      }
    }
    return null;
  }
  return { artifactId: parsed.aid, fileName: parsed.fn };
}

export async function deleteArtifactObjects(
  ports: KinloomServerPorts,
  artifactIds: readonly string[]
): Promise<void> {
  if (typeof ports.mediaStore.delete !== 'function' || artifactIds.length === 0) {
    return;
  }
  await Promise.all(
    artifactIds.map(async (id) => {
      try {
        await ports.mediaStore.delete?.(artifactMediaKey(id));
      } catch {
        // Best-effort R2 cleanup on revocation.
      }
    })
  );
}
