import { type KinloomServerPluginContext, parseKinloomConfig } from '@kinloom/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { base64UrlEncodeBytes } from '../../crypto.js';
import { KinloomHttpError } from '../../errors.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import {
  BOOK_RENDER_CACHE_LATEST_KEY,
  buildPdfArtifactsPayload,
  type CachedBookRenderManifest,
  cachedArtifactIdsForHash,
  cacheManifestKey,
  memberFormatCacheKey,
  memberVolumeCacheKey,
  normalizeBookRenderSpec,
  saveCachedRenderManifest,
  signCachedPdfArtifacts,
  verifyArtifactToken,
} from './artifactCache.js';
import type { compileArchivalBook } from './compiler.js';
import { computeCoverDimensionsOffline, computeInteriorGeometry } from './geometry.js';
import { assertExactRoutePath, parseJsonRouteRequest } from './httpRouteSchemas.js';
import { renderStoreAndCacheBookPdfs } from './pdfRenderPipeline.js';
import { createBookPublishingRuntimeContext } from './runtimeContext.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_ROUTE,
  type BookBuildReport,
  type BookPhysicalSpec,
  type PdfRendererPort,
} from './types.js';

const NOW_ISO = '2026-12-01T10:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const SAMPLE_HASH = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

function makeMinimalReport(): BookBuildReport {
  const physicalSpec: BookPhysicalSpec = {
    trimPreset: 'quarto-8.5x11',
    binding: 'hardcover-casewrap-glossy',
    paperStock: '80lb-coated-white-color',
    interiorPageCount: 24,
  };
  return {
    title: 'Alder Chronicle',
    subtitle: '',
    familyName: 'Alder',
    edition: 'public',
    colophonNotice: 'Synthetic test edition.',
    generatedAt: NOW_ISO,
    scope: { branchId: null, rootPersonId: null },
    counts: {
      includedPeople: 4,
      excludedLivingPeople: 1,
      includedEvents: 6,
      includedPlaces: 2,
      includedSources: 2,
      includedMedia: 0,
      excludedLivingMedia: 0,
      includedNarratives: 0,
      rawContentPages: 20,
      paddingPages: 4,
      finalPageCount: 24,
    },
    spec: physicalSpec,
    interiorGeometry: computeInteriorGeometry(physicalSpec),
    coverDimensions: computeCoverDimensionsOffline(physicalSpec),
    chapters: [{ id: 'ch-1', title: 'Chapter 1', startPage: 1, personCount: 4, mediaCount: 0 }],
    imageAudits: [],
    warnings: [],
    privacy: {
      edition: 'public',
      livingPeopleExcluded: 1,
      livingMediaExcluded: 0,
      reviewFlagsDetected: 0,
      reviewFlagsAcknowledged: true,
    },
  };
}

function makeSiteConfig() {
  return parseKinloomConfig({
    site: {
      title: 'Alder Chronicle',
      familyName: 'Alder',
      description: 'Synthetic test archive.',
      gedcomSourceName: 'ALDER_PIPELINE_TEST',
    },
    branches: [{ id: 'alder', label: 'Alder Branch', surnames: ['Alder'], lineageGroups: ['direct'] }],
  });
}

function makeTestPorts(): KinloomServerPorts {
  return createInMemoryServerPorts(makeSiteConfig(), { initialIso: NOW_ISO });
}

function makePluginContext(
  ports: KinloomServerPorts,
  path = '/api/plugins/book-publishing/compile'
): KinloomServerPluginContext {
  const siteConfig = makeSiteConfig();
  const url = new URL(`https://archive.example${path}`);
  return {
    request: new Request(url, { method: 'POST' }),
    url,
    principal: {
      kind: 'user',
      email: 'steward@example.org',
      display_name: 'Sidney Jones',
      role: 'admin',
    },
    siteConfig,
    ports,
    derivePluginSigningKey: async (purpose?: string) => `test-signing-key:${purpose ?? 'default'}`,
  };
}

function makeCompiledBook(report: BookBuildReport): ReturnType<typeof compileArchivalBook> {
  return {
    interiorHtml: '<html><body>Interior</body></html>',
    coverHtml: '<html><body>Cover</body></html>',
    pages: [],
    indexEntries: [],
    report,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('httpRouteSchemas route parsing helpers', () => {
  const SampleSchema = z.object({
    title: z.string().min(2, 'Title must be at least 2 characters.').optional(),
    count: z.number().int().min(1).optional(),
  });

  it('assertExactRoutePath accepts exact and trailing-slash paths and rejects mismatches with 404', () => {
    expect(() =>
      assertExactRoutePath({ url: new URL('https://archive.example/api/test') }, 'GET', '/api/test')
    ).not.toThrow();
    expect(() =>
      assertExactRoutePath({ url: new URL('https://archive.example/api/test///') }, 'GET', '/api/test')
    ).not.toThrow();

    try {
      assertExactRoutePath({ url: new URL('https://archive.example/api/test/extra') }, 'GET', '/api/test');
      expect.unreachable('Expected 404 KinloomHttpError');
    } catch (err) {
      expect(err).toBeInstanceOf(KinloomHttpError);
      const httpErr = err as KinloomHttpError;
      expect(httpErr.status).toBe(404);
      expect(httpErr.code).toBe('NOT_FOUND');
      expect(httpErr.message).toBe('Route GET /api/test/extra was not found.');
    }
  });

  it('parseJsonRouteRequest returns 404 for path mismatch, 400 for invalid JSON, and 422 for schema errors', async () => {
    await expect(
      parseJsonRouteRequest(
        {
          url: new URL('https://archive.example/api/compile/other'),
          request: new Request('https://archive.example/api/compile/other', {
            method: 'POST',
            body: '{}',
          }),
        },
        {
          expectedPath: '/api/compile',
          schema: SampleSchema,
          invalidMessage: 'Invalid request.',
        }
      )
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    await expect(
      parseJsonRouteRequest(
        {
          url: new URL('https://archive.example/api/compile'),
          request: new Request('https://archive.example/api/compile', {
            method: 'POST',
            body: '{not-valid-json',
          }),
        },
        {
          expectedPath: '/api/compile',
          schema: SampleSchema,
          invalidMessage: 'Invalid request.',
        }
      )
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_JSON' });

    await expect(
      parseJsonRouteRequest(
        {
          url: new URL('https://archive.example/api/compile'),
          request: new Request('https://archive.example/api/compile', {
            method: 'POST',
            body: JSON.stringify({ title: 'x' }),
          }),
        },
        {
          expectedPath: '/api/compile',
          schema: SampleSchema,
          invalidMessage: 'Invalid request.',
        }
      )
    ).rejects.toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Title must be at least 2 characters.',
    });
  });

  it('parseJsonRouteRequest supports allowEmptyBody while still rejecting invalid JSON', async () => {
    const emptyParsed = await parseJsonRouteRequest(
      {
        url: new URL('https://archive.example/api/member/compile'),
        request: new Request('https://archive.example/api/member/compile', {
          method: 'POST',
          body: '   ',
        }),
      },
      {
        expectedPath: '/api/member/compile',
        schema: SampleSchema,
        invalidMessage: 'Invalid member request.',
        allowEmptyBody: true,
      }
    );
    expect(emptyParsed).toEqual({});

    await expect(
      parseJsonRouteRequest(
        {
          url: new URL('https://archive.example/api/member/compile'),
          request: new Request('https://archive.example/api/member/compile', {
            method: 'POST',
            body: '   ',
          }),
        },
        {
          expectedPath: '/api/member/compile',
          schema: SampleSchema,
          invalidMessage: 'Invalid member request.',
        }
      )
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_JSON' });

    await expect(
      parseJsonRouteRequest(
        {
          url: new URL('https://archive.example/api/member/compile'),
          request: new Request('https://archive.example/api/member/compile', {
            method: 'POST',
            body: '{bad',
          }),
        },
        {
          expectedPath: '/api/member/compile',
          schema: SampleSchema,
          invalidMessage: 'Invalid member request.',
          allowEmptyBody: true,
        }
      )
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_JSON' });
  });
});

describe('artifactCache signing and extraKeys helpers', () => {
  it('saveCachedRenderManifest writes primary, latest, and deduplicated extraKeys with matching sha256', async () => {
    const ports = makeTestPorts();
    const runtime = createBookPublishingRuntimeContext({ artifactSigningSecret: 'test-secret' });
    const spec = normalizeBookRenderSpec({}, runtime.initialConfig);
    const { interiorArtifactId, coverArtifactId } = cachedArtifactIdsForHash(SAMPLE_HASH);
    const manifest: CachedBookRenderManifest = {
      version: 1,
      contentHash: SAMPLE_HASH,
      contentHashVersion: 2,
      compiledAt: NOW_ISO,
      renderer: 'test-renderer',
      format: 'portrait-pdf',
      spec,
      report: makeMinimalReport(),
      interiorArtifactId,
      coverArtifactId,
      interiorBytes: 120,
      coverBytes: 80,
    };

    const extraKey = memberFormatCacheKey('portrait-pdf');
    await saveCachedRenderManifest(ports, manifest, {
      extraKeys: [extraKey, extraKey, ''],
    });

    const primaryObj = await ports.mediaStore.get(cacheManifestKey(SAMPLE_HASH));
    const latestObj = await ports.mediaStore.get(BOOK_RENDER_CACHE_LATEST_KEY);
    const extraObj = await ports.mediaStore.get(extraKey);
    expect(primaryObj).not.toBeNull();
    expect(latestObj).not.toBeNull();
    expect(extraObj).not.toBeNull();
    expect(extraObj?.sha256).toBe(primaryObj?.sha256);
    const decoded = (await new Response(extraObj?.body).json()) as CachedBookRenderManifest;
    expect(decoded.contentHash).toBe(SAMPLE_HASH);
    expect(decoded.version).toBe(1);

    const portsNoLatest = makeTestPorts();
    const volKey = memberVolumeCacheKey('portrait-pdf', '', 2);
    await saveCachedRenderManifest(portsNoLatest, manifest, {
      updateLatestPointer: false,
      extraKeys: [volKey],
    });
    expect(await portsNoLatest.mediaStore.get(cacheManifestKey(SAMPLE_HASH))).not.toBeNull();
    expect(await portsNoLatest.mediaStore.get(BOOK_RENDER_CACHE_LATEST_KEY)).toBeNull();
    expect(await portsNoLatest.mediaStore.get(volKey)).not.toBeNull();
  });

  it('signCachedPdfArtifacts signs interior and cover tokens with custom filenames and optional inlineBase64', async () => {
    const ports = makeTestPorts();
    const runtime = createBookPublishingRuntimeContext({ artifactSigningSecret: 'test-secret' });
    const ctx = makePluginContext(ports);
    const { interiorArtifactId, coverArtifactId } = cachedArtifactIdsForHash(SAMPLE_HASH);

    const payload = await signCachedPdfArtifacts(runtime, {
      ctx,
      manifest: {
        interiorArtifactId,
        coverArtifactId,
        interiorBytes: 256,
        coverBytes: 128,
      },
      nowMs: NOW_MS,
      interiorFileName: 'kinloom-book-portrait-pdf-vol-2-interior.pdf',
      coverFileName: 'kinloom-book-portrait-pdf-vol-2-cover.pdf',
      inlineBase64: {
        interior_pdf_base64: 'aW50',
        cover_pdf_base64: 'Y292',
      },
    });

    expect(payload.interior_bytes).toBe(256);
    expect(payload.cover_bytes).toBe(128);
    expect(payload.interior_pdf_base64).toBe('aW50');
    expect(payload.cover_pdf_base64).toBe('Y292');
    expect(payload.interior_pdf_url.startsWith(`${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/`)).toBe(true);
    expect(payload.cover_pdf_url.startsWith(`${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/`)).toBe(true);

    const intToken = payload.interior_pdf_url.slice(`${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/`.length);
    const covToken = payload.cover_pdf_url.slice(`${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/`.length);
    const verifiedInt = await verifyArtifactToken(runtime, ctx, ports, intToken, NOW_MS);
    const verifiedCov = await verifyArtifactToken(runtime, ctx, ports, covToken, NOW_MS);
    expect(verifiedInt).toEqual({
      artifactId: interiorArtifactId,
      fileName: 'kinloom-book-portrait-pdf-vol-2-interior.pdf',
    });
    expect(verifiedCov).toEqual({
      artifactId: coverArtifactId,
      fileName: 'kinloom-book-portrait-pdf-vol-2-cover.pdf',
    });

    const directPayload = buildPdfArtifactsPayload({
      interiorArtifact: { artifactId: interiorArtifactId, token: 'tok-i', expiresAtIso: NOW_ISO },
      coverArtifact: { artifactId: coverArtifactId, token: 'tok-c', expiresAtIso: NOW_ISO },
      interiorBytes: 10,
      coverBytes: 20,
    });
    expect(directPayload).toEqual({
      interior_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/tok-i`,
      cover_pdf_url: `${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/tok-c`,
      interior_bytes: 10,
      cover_bytes: 20,
      expires_at: NOW_ISO,
    });
  });
});

describe('renderStoreAndCacheBookPdfs', () => {
  it('renders PDFs, writes extraManifestKeys, returns inline base64, and fires progress hooks', async () => {
    const ports = makeTestPorts();
    const runtime = createBookPublishingRuntimeContext({ artifactSigningSecret: 'test-secret' });
    const ctx = makePluginContext(ports);
    const spec = normalizeBookRenderSpec({}, runtime.initialConfig);
    const report = makeMinimalReport();
    const interiorBytes = new TextEncoder().encode('%PDF-1.4\ninterior\n%%EOF');
    const coverBytes = new TextEncoder().encode('%PDF-1.4\ncover\n%%EOF');
    const events: string[] = [];

    const pdfRenderer: PdfRendererPort = {
      adapterKind: 'stub-renderer',
      renderInterior: async () => interiorBytes,
      renderCover: async () => coverBytes,
    };

    const extraKey = memberFormatCacheKey('landscape-pdf');
    const result = await renderStoreAndCacheBookPdfs({
      runtime,
      ctx,
      ports,
      pdfRenderer,
      compiled: makeCompiledBook(report),
      contentHash: SAMPLE_HASH,
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
      format: 'landscape-pdf',
      spec,
      extraManifestKeys: [extraKey],
      includeInlineBase64: true,
      onBeforeRenderCover: () => events.push('cover'),
      onBeforeSaveManifest: () => events.push('save'),
    });

    expect(events).toEqual(['cover', 'save']);
    expect(result.interiorPdf).toBe(interiorBytes);
    expect(result.coverPdf).toBe(coverBytes);
    expect(result.manifest.version).toBe(1);
    expect(result.manifest.contentHashVersion).toBe(2);
    expect(result.manifest.interiorBytes).toBe(interiorBytes.byteLength);
    expect(result.manifest.coverBytes).toBe(coverBytes.byteLength);
    expect(result.artifacts.interior_pdf_base64).toBe(base64UrlEncodeBytes(interiorBytes));
    expect(result.artifacts.cover_pdf_base64).toBe(base64UrlEncodeBytes(coverBytes));
    expect(await ports.mediaStore.get(extraKey)).not.toBeNull();
    expect(await ports.mediaStore.get(cacheManifestKey(SAMPLE_HASH))).not.toBeNull();
    expect(await ports.mediaStore.get(BOOK_RENDER_CACHE_LATEST_KEY)).not.toBeNull();
  });

  it('fires 4-second heartbeat ticks and clears the timer in finally when renderInterior throws', async () => {
    vi.useFakeTimers();
    const ports = makeTestPorts();
    const runtime = createBookPublishingRuntimeContext({ artifactSigningSecret: 'test-secret' });
    const ctx = makePluginContext(ports);
    const spec = normalizeBookRenderSpec({}, runtime.initialConfig);
    const report = makeMinimalReport();
    let heartbeatCount = 0;

    const pdfRenderer: PdfRendererPort = {
      adapterKind: 'stub-renderer',
      renderInterior: async () =>
        new Promise<Uint8Array>((_resolve, reject) => {
          setTimeout(() => reject(new Error('renderer crashed')), 9000);
        }),
      renderCover: async () => new Uint8Array(),
    };

    const promise = renderStoreAndCacheBookPdfs({
      runtime,
      ctx,
      ports,
      pdfRenderer,
      compiled: makeCompiledBook(report),
      contentHash: SAMPLE_HASH,
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
      format: 'portrait-pdf',
      spec,
      interiorErrorAction: 'rendering the 24-page interior PDF',
      volumeTitle: 'Volume I',
      onInteriorHeartbeat: () => {
        heartbeatCount += 1;
      },
    });
    const assertion = expect(promise).rejects.toThrow(KinloomHttpError);

    await vi.advanceTimersByTimeAsync(9000);
    await assertion;
    expect(heartbeatCount).toBe(2);

    await vi.advanceTimersByTimeAsync(20000);
    expect(heartbeatCount).toBe(2);
  });

  it('clears the heartbeat timer in finally when storeSignedArtifact fails', async () => {
    vi.useFakeTimers();
    const ports = makeTestPorts();
    ports.mediaStore.put = async () => {
      throw new Error('storage write failed');
    };
    const runtime = createBookPublishingRuntimeContext({ artifactSigningSecret: 'test-secret' });
    const ctx = makePluginContext(ports);
    const spec = normalizeBookRenderSpec({}, runtime.initialConfig);
    const report = makeMinimalReport();
    let heartbeatCount = 0;

    const pdfRenderer: PdfRendererPort = {
      adapterKind: 'stub-renderer',
      renderInterior: async () =>
        new Promise<Uint8Array>((resolve) => {
          setTimeout(() => resolve(new Uint8Array([1, 2, 3])), 4500);
        }),
      renderCover: async () => new Uint8Array(),
    };

    const promise = renderStoreAndCacheBookPdfs({
      runtime,
      ctx,
      ports,
      pdfRenderer,
      compiled: makeCompiledBook(report),
      contentHash: SAMPLE_HASH,
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
      format: 'portrait-pdf',
      spec,
      onInteriorHeartbeat: () => {
        heartbeatCount += 1;
      },
    });
    const assertion = expect(promise).rejects.toThrow(KinloomHttpError);

    await vi.advanceTimersByTimeAsync(4500);
    await assertion;
    expect(heartbeatCount).toBe(1);

    await vi.advanceTimersByTimeAsync(20000);
    expect(heartbeatCount).toBe(1);
  });
});
