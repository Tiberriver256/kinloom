import zlib from 'node:zlib';
import {
  type AtomicMutationOp,
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookPublishingBackend,
  compileArchive,
  evaluateBookBackendChangeCheck,
  extractCollectionsFromSnapshot,
  type MediaStore,
  parseKinloomConfig,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import type { FixedClock } from '../../adapters/systemClock.js';
import { sha256Hex } from '../../crypto.js';
import { createKinloomServer } from '../../http/router.js';
import { MEDIA_CONTENT_SECURITY_POLICY } from '../../http/securityHeaders.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import { createBookPublishingServerPlugin } from '../bookPublishing.js';
import {
  artifactMediaKey,
  cachedArtifactIdsForHash,
  cachedEpubArtifactIdForHash,
  loadCachedRenderManifest,
  memberVolumeCacheKey,
  sanitizeBookArtifactFilename,
  storeSignedArtifact,
} from './artifactCache.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE,
  BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE,
  BOOK_PUBLISHING_PREBUILT_ROUTE,
} from './backendControlPlane.js';
import { buildEpubBundleZip, buildFallbackEpubCoverPng, validateEpubPackageAsync } from './epubFromIr.js';
import { hydrateBookMediaForEpub } from './mediaHydration.js';
import { createBookPublishingRuntimeContext } from './runtimeContext.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_ROUTE,
  BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE,
  BOOK_PUBLISHING_MEMBER_STATUS_ROUTE,
} from './types.js';

const SESSION_SECRET = 'test-epub-multivolume-routes-secret-32-chars!!';
const CI_TOKEN = 'ci-secret-token-for-multivolume-epub-12345';

function makeSiteConfig() {
  return parseKinloomConfig({
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      description: 'Synthetic test archive for multi-volume EPUB routes.',
      gedcomSourceName: 'ALDER_EPUB_TEST',
    },
    branches: [{ id: 'alder', label: 'Alder Line', surnames: ['Alder'], lineageGroups: ['direct'] }],
  });
}

function makeFakeBackend(): BookPublishingBackend {
  return {
    id: 'fake-epub-backend',
    kind: 'github-actions',
    displayName: 'GitHub Actions (Test)',
    version: '0.175.0',
    capabilities: {
      supportsLiveHealth: true,
      supportsSchedule: true,
      supportsManualTrigger: true,
      supportsDeploymentSync: true,
    },
    async checkForChanges(ctx) {
      return evaluateBookBackendChangeCheck(ctx);
    },
    async triggerBuild(ctx) {
      return {
        accepted: true,
        status: 'queued',
        runId: 'run-1',
        runUrl: null,
        triggeredAt: ctx.nowIso,
        message: 'Queued',
      };
    },
    async getSchedule() {
      return {
        supported: true,
        enabled: true,
        cron: '0 6 * * *',
        timezone: 'UTC',
        description: 'Daily',
        lastRunAt: null,
        nextRunAt: null,
        source: '.github/workflows/kinloom-book-publish.yml',
      };
    },
    async updateSchedule(_ctx, update) {
      return {
        supported: true,
        enabled: update.enabled,
        cron: update.cron,
        timezone: update.timezone ?? 'UTC',
        description: 'Updated',
        lastRunAt: null,
        nextRunAt: null,
        source: '.github/workflows/kinloom-book-publish.yml',
      };
    },
    async getHealth(ctx) {
      return {
        backendId: 'fake-epub-backend',
        backendKind: 'github-actions',
        status: 'healthy',
        monitored: true,
        summary: 'Healthy',
        checkedAt: ctx.nowIso,
        lastBuildAt: ctx.lastBuildAt,
        lastBuildStatus: ctx.lastBuildStatus,
        contentHashDrift: false,
        pluginVersionDrift: false,
        deployedPluginVersion: ctx.pluginVersion,
        expectedPluginVersion: ctx.pluginVersion,
        checks: [],
      };
    },
    async inspectSetup(ctx) {
      return {
        backendId: 'fake-epub-backend',
        backendKind: 'github-actions',
        ready: true,
        summary: 'Ready',
        checkedAt: ctx.nowIso,
        checks: [],
      };
    },
    async syncDeployment(ctx, req) {
      return {
        updated: true,
        targetVersion: req.targetVersion,
        previousVersion: ctx.syncedPluginVersion,
        targetResource: '.github/workflows/kinloom-book-publish.yml',
        summary: 'Synced',
        syncedAt: ctx.nowIso,
      };
    },
  };
}

function makeWebpHeaderBytes(): Uint8Array {
  // Minimal valid RIFF....WEBP VP8L header bytes
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c, 0x0d,
    0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x00, 0x07, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
}

function makeCreateOp(
  entityType: AtomicMutationOp['entity_type'],
  entityId: string,
  slug: string,
  payload: Record<string, unknown>
): AtomicMutationOp {
  return {
    entity_type: entityType,
    entity_id: entityId,
    slug,
    action: 'create',
    expected_parent_revision_id: null,
    summary: `Seed ${entityId}`,
    has_primary_source: true,
    before_json: null,
    after_json: toEntityPayload(payload),
  };
}

async function seedSessionCookie(
  ports: Pick<ReturnType<typeof createInMemoryServerPorts>, 'repository' | 'clock'>,
  email: string,
  role: 'admin' | 'editor'
): Promise<string> {
  await ports.repository.upsertUser({
    email,
    display_name: role === 'admin' ? 'Archive Steward' : 'Family Member',
    role,
    added_by: 'system',
    added_at: '2026-12-01T10:00:00.000Z',
    last_login_at: '2026-12-01T10:00:00.000Z',
  });
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock as FixedClock,
    ttlSeconds: 3600,
    payload: { kind: 'user', email, display_name: 'Member', role },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

describe('Phase B server multi-volume EPUB control plane, cache, hydration, and HTTP routes', () => {
  it('uploads, persists, validates R2 head, and serves multi-volume EPUBs and .zip box-set bundles with strict headers', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: makeFakeBackend(),
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });
    const memberCookie = await seedSessionCookie(ports, 'member@example.org', 'editor');

    const contentHash = `sha256:${'a'.repeat(64)}`;
    const vol1Bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6]);
    const vol2Bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 7, 8, 9, 10, 11, 12]);
    const bundleZip = buildEpubBundleZip(
      [
        { volumeNumber: 1, totalVolumes: 2, bytes: vol1Bytes, filename: 'book-vol-01.epub' },
        { volumeNumber: 2, totalVolumes: 2, bytes: vol2Bytes, filename: 'book-vol-02.epub' },
      ],
      { title: 'Alder Family Archive', familyName: 'Alder' }
    );

    const [vol1Sha, vol2Sha, zipSha] = await Promise.all([
      sha256Hex(vol1Bytes),
      sha256Hex(vol2Bytes),
      sha256Hex(bundleZip.bytes),
    ]);

    // 1. Reject mismatched MIME on .zip direct upload
    const badMimeRes = await server.fetch(
      new Request(
        `https://archive.example${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?contentHash=${encodeURIComponent(contentHash)}&filename=${encodeURIComponent(bundleZip.filename)}`,
        {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${CI_TOKEN}`,
            'content-type': 'application/epub+zip',
          },
          body: bundleZip.bytes,
        }
      )
    );
    expect(badMimeRes.status).toBe(400);

    // 2. Upload Volume 1 & Volume 2 EPUBs directly
    for (const [filename, bytes, sha] of [
      ['book-vol-01.epub', vol1Bytes, vol1Sha],
      ['book-vol-02.epub', vol2Bytes, vol2Sha],
    ] as const) {
      const upRes = await server.fetch(
        new Request(
          `https://archive.example${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?contentHash=${encodeURIComponent(contentHash)}&filename=${encodeURIComponent(filename)}`,
          {
            method: 'PUT',
            headers: {
              authorization: `Bearer ${CI_TOKEN}`,
              'content-type': 'application/epub+zip',
              'content-length': String(bytes.byteLength),
              'x-kinloom-sha256': sha,
            },
            body: bytes,
          }
        )
      );
      expect(upRes.status).toBe(201);
    }

    // 3. Reject publish when preuploaded .zip is missing in R2 (head check)
    const missingZipPublish = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash,
          engineVersion: BOOK_TYPST_ENGINE_VERSION,
          irSchemaVersion: BOOK_IR_SCHEMA_VERSION,
          edition: 'private',
          totalPeople: 42,
          totalVolumes: 1,
          epubTotalVolumes: 2,
          artifacts: [
            {
              artifactId: 'epub-bundle',
              format: 'epub-bundle',
              kind: 'epub-bundle',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Alder Family Archive (All 2 EPUB Volumes)',
              filename: bundleZip.filename,
              contentType: 'application/zip',
              epubVolumeCount: 2,
              kindleCompatible: true,
              preuploaded: true,
              byteLength: bundleZip.bytes.byteLength,
              sha256: `sha256:${zipSha}`,
            },
          ],
        }),
      })
    );
    expect(missingZipPublish.status).toBe(400);

    // 4. Upload .zip via multipart endpoints (proving multipart accepts .zip + application/zip)
    const startRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash,
          filename: bundleZip.filename,
          contentType: 'application/zip',
          sha256: `sha256:${zipSha}`,
        }),
      })
    );
    expect(startRes.status).toBe(201);
    const { uploadId } = (await startRes.json()) as { uploadId: string };

    const partRes = await server.fetch(
      new Request(
        `https://archive.example${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE}?contentHash=${encodeURIComponent(contentHash)}&filename=${encodeURIComponent(bundleZip.filename)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=1`,
        {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${CI_TOKEN}`,
            'content-type': 'application/octet-stream',
            'content-length': String(bundleZip.bytes.byteLength),
          },
          body: bundleZip.bytes,
        }
      )
    );
    expect(partRes.status).toBe(200);
    const { etag } = (await partRes.json()) as { etag: string };

    const completeRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash,
          filename: bundleZip.filename,
          uploadId,
          parts: [{ partNumber: 1, etag }],
        }),
      })
    );
    expect(completeRes.status).toBe(200);

    // 5. Reject invalid epub-bundle volumeNumber !== 1
    const badBundleVol = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash,
          edition: 'private',
          totalPeople: 42,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'epub-bundle',
              format: 'epub-bundle',
              kind: 'epub-bundle',
              volumeNumber: 2,
              totalVolumes: 2,
              volumeTitle: 'Invalid',
              filename: bundleZip.filename,
              contentType: 'application/zip',
              preuploaded: true,
              byteLength: bundleZip.bytes.byteLength,
              sha256: `sha256:${zipSha}`,
            },
          ],
        }),
      })
    );
    expect(badBundleVol.status).toBe(400);

    // 6. Publish full manifest with 2 EPUB volumes + 1 epub-bundle
    const publishRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash,
          engineVersion: BOOK_TYPST_ENGINE_VERSION,
          irSchemaVersion: BOOK_IR_SCHEMA_VERSION,
          edition: 'private',
          totalPeople: 42,
          totalVolumes: 1,
          epubTotalVolumes: 2,
          artifacts: [
            {
              artifactId: 'epub-vol-01',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 1,
              totalVolumes: 2,
              volumeTitle: 'Volume 1 of 2 (1780-1860)',
              filename: 'book-vol-01.epub',
              contentType: 'application/epub+zip',
              kindleCompatible: true,
              preuploaded: true,
              byteLength: vol1Bytes.byteLength,
              sha256: `sha256:${vol1Sha}`,
            },
            {
              artifactId: 'epub-vol-02',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 2,
              totalVolumes: 2,
              volumeTitle: 'Volume 2 of 2 (1861-1940)',
              filename: 'book-vol-02.epub',
              contentType: 'application/epub+zip',
              kindleCompatible: true,
              preuploaded: true,
              byteLength: vol2Bytes.byteLength,
              sha256: `sha256:${vol2Sha}`,
            },
            {
              artifactId: 'epub-bundle',
              format: 'epub-bundle',
              kind: 'epub-bundle',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Alder Family Archive (All 2 EPUB Volumes)',
              filename: bundleZip.filename,
              contentType: 'application/zip',
              epubVolumeCount: 2,
              kindleCompatible: true,
              preuploaded: true,
              byteLength: bundleZip.bytes.byteLength,
              sha256: `sha256:${zipSha}`,
            },
          ],
        }),
      })
    );
    expect(publishRes.status).toBe(201);

    // 7. Read back manifest via GET /prebuilt
    const prebuiltRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_PREBUILT_ROUTE}`, {
        headers: { cookie: memberCookie },
      })
    );
    expect(prebuiltRes.status).toBe(200);
    const prebuiltBody = (await prebuiltRes.json()) as {
      readonly manifest: {
        readonly epubTotalVolumes?: number;
        readonly artifacts: readonly {
          readonly artifactId: string;
          readonly format: string;
          readonly kind: string;
          readonly epubVolumeCount?: number;
          readonly kindleCompatible?: boolean;
        }[];
      };
    };
    expect(prebuiltBody.manifest.epubTotalVolumes).toBe(2);
    expect(prebuiltBody.manifest.artifacts).toHaveLength(3);
    expect(prebuiltBody.manifest.artifacts.find((a) => a.artifactId === 'epub-bundle')).toMatchObject({
      format: 'epub-bundle',
      kind: 'epub-bundle',
      epubVolumeCount: 2,
      kindleCompatible: true,
    });

    // 8. Download via ?volume=2 query param and direct artifactId
    const vol2QueryRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub?volume=2`, {
        headers: { cookie: memberCookie },
      })
    );
    expect(vol2QueryRes.status).toBe(200);
    expect(vol2QueryRes.headers.get('content-type')).toBe('application/epub+zip');
    expect(vol2QueryRes.headers.get('content-disposition')).toBe('attachment; filename="book-vol-02.epub"');
    expect(vol2QueryRes.headers.get('content-security-policy')).toBe(MEDIA_CONTENT_SECURITY_POLICY);
    expect(vol2QueryRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await vol2QueryRes.arrayBuffer())).toEqual(vol2Bytes);

    // 9. Download .zip box-set with strict application/zip attachment headers
    const zipDownloadRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub-bundle`, {
        headers: { cookie: memberCookie },
      })
    );
    expect(zipDownloadRes.status).toBe(200);
    expect(zipDownloadRes.headers.get('content-type')).toBe('application/zip');
    expect(zipDownloadRes.headers.get('content-disposition')).toBe(
      `attachment; filename="${bundleZip.filename}"`
    );
    expect(zipDownloadRes.headers.get('content-security-policy')).toBe(MEDIA_CONTENT_SECURITY_POLICY);
    expect(zipDownloadRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await zipDownloadRes.arrayBuffer())).toEqual(bundleZip.bytes);

    // 10. Reject invalid ?volume= param and anonymous access on private site
    const badVolParamRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub?volume=abc`, {
        headers: { cookie: memberCookie },
      })
    );
    expect(badVolParamRes.status).toBe(400);

    const anonRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub-bundle`)
    );
    expect(anonRes.status).toBe(401);
  });

  it('supports volume-scoped EPUB and .zip keys in artifactCache while enforcing #321 R2 head existence checks', async () => {
    const hash = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    expect(sanitizeBookArtifactFilename('alder-epub-volumes.zip')).toBe('alder-epub-volumes.zip');
    expect(artifactMediaKey(cachedEpubArtifactIdForHash(hash, 3))).toBe(
      'plugins/book-publishing/cache_0123456789abcdef01234567_epub_v3.epub'
    );
    expect(artifactMediaKey(cachedArtifactIdsForHash(hash).epubBundleArtifactId)).toBe(
      'plugins/book-publishing/cache_0123456789abcdef01234567_epub_bundle.zip'
    );

    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const runtime = createBookPublishingRuntimeContext({
      artifactSigningSecret: SESSION_SECRET,
    });
    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          createBookPublishingServerPlugin({
            artifactSigningSecret: SESSION_SECRET,
          }),
        ],
      },
    });

    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const signed = await storeSignedArtifact(runtime, {
      ctx: {
        request: new Request('https://archive.example/'),
        url: new URL('https://archive.example/'),
        mode: 'public',
        principal: { kind: 'anonymous' },
        siteConfig,
        ports,
        derivePluginSigningKey: async () => SESSION_SECRET,
      },
      ports,
      bytes: zipBytes,
      fileName: 'alder-epub-volumes.zip',
      nowMs: Date.parse(ports.clock.nowIso()),
      artifactId: cachedArtifactIdsForHash(hash).epubBundleArtifactId,
    });

    const artifactRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${signed.token}`)
    );
    expect(artifactRes.status).toBe(200);
    expect(artifactRes.headers.get('content-type')).toBe('application/zip');
    expect(artifactRes.headers.get('content-disposition')).toBe(
      'attachment; filename="alder-epub-volumes.zip"'
    );
    expect(artifactRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await artifactRes.arrayBuffer())).toEqual(zipBytes);

    // Verify loadCachedRenderManifest drops stale cache when R2 head says missing
    const epubVol2Id = cachedEpubArtifactIdForHash(hash, 2);
    const manifestKey = memberVolumeCacheKey('epub', '', 2);
    const manifestJson = JSON.stringify({
      version: 1,
      contentHash: hash,
      compiledAt: ports.clock.nowIso(),
      renderer: 'kinloom-epub3-ir-v2',
      format: 'epub',
      spec: {
        title: 'Alder',
        subtitle: '',
        dedication: '',
        trimPreset: 'quarto-8.5x11',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
        branchId: '',
        rootPersonId: '',
        proofMarks: false,
        volumeNumber: 2,
      },
      report: {},
      interiorArtifactId: '',
      coverArtifactId: '',
      interiorBytes: 0,
      coverBytes: 0,
      epubArtifactId: epubVol2Id,
      epubBytes: 123,
    });
    const manifestBytes = new TextEncoder().encode(manifestJson);
    await ports.mediaStore.put({
      key: manifestKey,
      body: manifestBytes.buffer.slice(0),
      contentType: 'application/json',
      sha256: await sha256Hex(manifestBytes),
    });

    // Without the EPUB blob in mediaStore, loadCachedRenderManifest must return null
    expect(await loadCachedRenderManifest(ports, manifestKey)).toBeNull();
  });

  it('skips WebP assets cleanly during Worker on-demand EPUB hydration so epubFromIr never throws or embeds WebP', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const pngBytes = buildFallbackEpubCoverPng(100, 120);
    const webpBytes = makeWebpHeaderBytes();

    const putObj = async (key: string, bytes: Uint8Array, contentType: string): Promise<void> => {
      await ports.mediaStore.put({
        key,
        body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        contentType,
        sha256: await sha256Hex(bytes),
      });
    };

    await putObj('media/sidney-portrait.png', pngBytes, 'image/png');
    await putObj('media/census-scan.webp', webpBytes, 'image/webp');
    // Mislabeled extension + content-type carrying WebP RIFF magic bytes
    await putObj('media/mislabeled-scan.jpg', webpBytes, 'image/jpeg');

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Archive Steward', author_type: 'system_seed' },
      nowIso: '2026-12-01T10:00:00.000Z',
      operations: [
        makeCreateOp('person', 'p-sidney', 'sidney-alder', {
          id: 'p-sidney',
          slug: 'sidney-alder',
          full_name: 'Sidney Alder',
          given_name: 'Sidney',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'direct',
          birth_edtf: '1875',
          death_edtf: '1945',
          branch: 'alder',
          portrait_url: '/media/sidney-portrait.png',
          has_primary_source: true,
        }),
        makeCreateOp('media', 'm-webp', 'm-webp', {
          id: 'm-webp',
          person_id: 'p-sidney',
          caption: 'WebP Census Scan',
          file: '/media/census-scan.webp',
          kind: 'record_scan',
          mime_type: 'image/webp',
          has_primary_source: true,
        }),
        makeCreateOp('media', 'm-mislabeled', 'm-mislabeled', {
          id: 'm-mislabeled',
          person_id: 'p-sidney',
          caption: 'Mislabeled WebP Scan',
          file: '/media/mislabeled-scan.jpg',
          kind: 'record_scan',
          mime_type: 'image/jpeg',
          has_primary_source: true,
        }),
      ],
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [createBookPublishingServerPlugin({ artifactSigningSecret: SESSION_SECRET })],
      },
    });
    const cookie = await seedSessionCookie(ports, 'steward@example.org', 'admin');

    // Direct hydration unit check
    const snapshot = await ports.repository.loadActiveSnapshot();
    const collections = extractCollectionsFromSnapshot(snapshot);
    const compiled = compileArchive({
      ...collections,
      siteConfig,
      mode: 'private',
      generatedAt: ports.clock.nowIso(),
      referenceYear: 2026,
    });

    const hydrated = await hydrateBookMediaForEpub({
      bundle: compiled.bundle,
      ctx: {
        request: new Request('https://archive.example/'),
        url: new URL('https://archive.example/'),
        mode: 'public',
        principal: { kind: 'anonymous' },
        siteConfig,
        ports,
        derivePluginSigningKey: async () => SESSION_SECRET,
      },
      ports,
    });
    expect(hydrated.hydratedCount).toBe(1);
    expect(hydrated.skippedWebpCount).toBe(2);
    expect(hydrated.warnings).toHaveLength(2);
    expect(hydrated.resolveMediaAsset('/media/sidney-portrait.png')).not.toBeNull();
    expect(hydrated.resolveMediaAsset('/media/census-scan.webp')).toBeNull();
    expect(hydrated.resolveMediaAsset('/media/mislabeled-scan.jpg')).toBeNull();

    // Full HTTP POST /member/compile check
    const compileRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: { cookie, origin: 'https://archive.example', 'content-type': 'application/json' },
        body: JSON.stringify({ format: 'epub' }),
      })
    );
    expect(compileRes.status).toBe(200);
    const compileBody = (await compileRes.json()) as {
      readonly warnings?: readonly string[];
      readonly artifacts: { readonly epub_url: string };
    };
    expect(compileBody.warnings?.length).toBeGreaterThanOrEqual(2);

    const dlRes = await server.fetch(
      new Request(`https://archive.example${compileBody.artifacts.epub_url}`, {
        headers: { cookie },
      })
    );
    expect(dlRes.status).toBe(200);
    const epubBytes = new Uint8Array(await dlRes.arrayBuffer());
    const validation = await validateEpubPackageAsync(epubBytes, {
      inflateRaw: (buf) => new Uint8Array(zlib.inflateRawSync(buf)),
    });
    expect(validation.valid).toBe(true);
    expect(validation.webpEntries).toEqual([]);
  });

  it('plans, compiles, caches, and serves multi-volume on-demand EPUBs via ?volume=N and JSON volumeNumber', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const pngBytes = buildFallbackEpubCoverPng(100, 120);
    const pngSha = await sha256Hex(pngBytes);

    // Create 12 deceased ancestors across 2 centuries with large probed media sizes (> 46 MiB total)
    // so planArchivalBookVolumes splits the archive into 2+ volumes deterministically.
    const ops: AtomicMutationOp[] = [];
    for (let i = 1; i <= 12; i += 1) {
      const hex = i.toString(16).padStart(64, '0');
      const mediaKey = `media/${hex}.png`;
      await basePorts.mediaStore.put({
        key: mediaKey,
        body: pngBytes.buffer.slice(
          pngBytes.byteOffset,
          pngBytes.byteOffset + pngBytes.byteLength
        ) as ArrayBuffer,
        contentType: 'image/png',
        sha256: pngSha,
      });
      const birthYear = 1780 + i * 12;
      ops.push(
        makeCreateOp('person', `p-${i}`, `ancestor-${i}`, {
          id: `p-${i}`,
          slug: `ancestor-${i}`,
          full_name: `Ancestor ${i} Alder`,
          given_name: `Ancestor ${i}`,
          surname: 'Alder',
          alt_names: [],
          sex: i % 2 === 0 ? 'F' : 'M',
          is_living: false,
          lineage_group: 'direct',
          birth_edtf: String(birthYear),
          death_edtf: String(birthYear + 60),
          branch: 'alder',
          portrait_url: `/${mediaKey}`,
          has_primary_source: true,
        })
      );
      if (i > 1) {
        ops.push(
          makeCreateOp('kinship_edge', `k-${i}`, `k-${i}`, {
            from: `p-${i - 1}`,
            to: `p-${i}`,
            relation: 'parent',
          })
        );
      }
    }

    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Archive Steward', author_type: 'system_seed' },
      nowIso: '2026-12-01T10:00:00.000Z',
      operations: ops,
    });

    // Report 10 MiB per content-addressed ancestor portrait during head probes -> 120 MiB total -> multi-volume!
    const origHead = basePorts.mediaStore.head.bind(basePorts.mediaStore);
    const origGet = basePorts.mediaStore.get.bind(basePorts.mediaStore);
    const origPut = basePorts.mediaStore.put.bind(basePorts.mediaStore);
    const origDelete = basePorts.mediaStore.delete?.bind(basePorts.mediaStore);
    const sizedStore: MediaStore = {
      async head(key: string) {
        if (/^media\/[a-f0-9]{64}\.png$/i.test(key)) {
          return { exists: true, sizeBytes: 10 * 1024 * 1024, contentType: 'image/png' };
        }
        return origHead(key);
      },
      get: origGet,
      put: origPut,
      ...(origDelete ? { delete: origDelete } : {}),
    };
    const ports = { ...basePorts, mediaStore: sizedStore };

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [createBookPublishingServerPlugin({ artifactSigningSecret: SESSION_SECRET })],
      },
    });
    const cookie = await seedSessionCookie(ports, 'steward@example.org', 'admin');

    // 1. GET /member/status exposes volume_plans_by_format['epub']
    const statusRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie },
      })
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      readonly pdf_available: boolean;
      readonly volume_plans_by_format: Record<
        string,
        Record<string, { readonly is_multi_volume: boolean; readonly total_volumes: number }>
      >;
    };
    expect(statusBody.pdf_available).toBe(false);
    expect(statusBody.volume_plans_by_format['epub']?.['']?.is_multi_volume).toBe(true);
    const totalVolumes = statusBody.volume_plans_by_format['epub']?.['']?.total_volumes ?? 0;
    expect(totalVolumes).toBeGreaterThanOrEqual(2);

    // 2. Reject out-of-range volume number
    const badVolRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: { cookie, origin: 'https://archive.example', 'content-type': 'application/json' },
        body: JSON.stringify({ format: 'epub', volumeNumber: 99 }),
      })
    );
    expect(badVolRes.status).toBe(422);

    // 3. Compile Volume 2 via ?volume=2 query parameter
    const compileVol2Res = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}?volume=2`, {
        method: 'POST',
        headers: { cookie, origin: 'https://archive.example', 'content-type': 'application/json' },
        body: JSON.stringify({ format: 'epub' }),
      })
    );
    expect(compileVol2Res.status).toBe(200);
    const compileVol2Body = (await compileVol2Res.json()) as {
      readonly cached: boolean;
      readonly format: string;
      readonly volume_number: number;
      readonly total_volumes: number;
      readonly artifacts: { readonly epub_url: string };
    };
    expect(compileVol2Body.cached).toBe(false);
    expect(compileVol2Body.format).toBe('epub');
    expect(compileVol2Body.volume_number).toBe(2);
    expect(compileVol2Body.total_volumes).toBe(totalVolumes);

    // Validate the emitted Volume 2 EPUB passes structural validation
    const dlVol2 = await server.fetch(
      new Request(`https://archive.example${compileVol2Body.artifacts.epub_url}`, {
        headers: { cookie },
      })
    );
    expect(dlVol2.status).toBe(200);
    const vol2EpubBytes = new Uint8Array(await dlVol2.arrayBuffer());
    const validation = await validateEpubPackageAsync(vol2EpubBytes, {
      inflateRaw: (buf) => new Uint8Array(zlib.inflateRawSync(buf)),
    });
    expect(validation.valid).toBe(true);
    expect(validation.hasTocNcx).toBe(true);

    // 4. Repeat request for Volume 2 hits cache cleanly
    const cachedVol2Res = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: { cookie, origin: 'https://archive.example', 'content-type': 'application/json' },
        body: JSON.stringify({ format: 'epub', volumeNumber: 2 }),
      })
    );
    expect(cachedVol2Res.status).toBe(200);
    const cachedVol2Body = (await cachedVol2Res.json()) as {
      readonly cached: boolean;
      readonly volume_number: number;
    };
    expect(cachedVol2Body.cached).toBe(true);
    expect(cachedVol2Body.volume_number).toBe(2);

    // 5. GET /member/status now exposes cached_renders_by_volume['epub::::vol-2'] even with pdf_available === false
    const statusAfterRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie },
      })
    );
    expect(statusAfterRes.status).toBe(200);
    const statusAfterBody = (await statusAfterRes.json()) as {
      readonly cached_renders_by_volume: Record<
        string,
        { readonly format: string; readonly volume_number: number; readonly up_to_date: boolean }
      >;
    };
    expect(statusAfterBody.cached_renders_by_volume['epub::::vol-2']).toMatchObject({
      format: 'epub',
      volume_number: 2,
      up_to_date: true,
    });
  });
});
