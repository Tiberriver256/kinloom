import {
  type ArchiveBundle,
  asRevisionId,
  asSha256Hex,
  type BookPublishingBackend,
  computeBookConfigHash,
  evaluateBookBackendChangeCheck,
  parseKinloomConfig,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { createKinloomServer } from '../../http/router.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import { createSyntheticHistoricalPerson } from '../../testing/contract/harness.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE,
  BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE,
  BOOK_PUBLISHING_BACKEND_HEALTH_ROUTE,
  BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE,
  BOOK_PUBLISHING_BACKEND_SETUP_ROUTE,
  BOOK_PUBLISHING_BACKEND_SYNC_ROUTE,
  BOOK_PUBLISHING_BACKEND_TRIGGER_ROUTE,
  BOOK_PUBLISHING_BUILD_CHECK_ROUTE,
  BOOK_PUBLISHING_CI_MEDIA_ROUTE,
  BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE,
  createBookBackendControlPlaneRoutes,
  resolveCachedBookContentHash,
} from './backendControlPlane.js';
import { createBookPublishingServerPlugin } from './serverPlugin.js';
import { InMemoryBookPublishingStateStore } from './stateStore.js';

const SESSION_SECRET = 'test-book-control-plane-branches-secret-32!!';

function makeEmptyArchiveBundle(generatedAt: string, people: ArchiveBundle['people'] = []): ArchiveBundle {
  return {
    meta: {
      build_mode: 'public',
      generated_at: generatedAt,
      counts: {
        people: people.length,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
        media: 0,
        narratives: 0,
      },
    },
    people,
    places: [],
    events: [],
    media: [],
    narratives: [],
    sources: [],
    residence_spans: [],
    place_ancestors: {},
    kinship: [],
  };
}
const CI_TOKEN = 'ci-token-branches-synthetic-987654';
const SAMPLE_HASH = `sha256:${'a'.repeat(64)}`;
const SAMPLE_HEX = 'b'.repeat(64);

function makeSiteConfig() {
  return parseKinloomConfig({
    site: {
      title: 'Jones Family Archive',
      familyName: 'Jones',
      description: 'Synthetic test archive',
      gedcomSourceName: 'JONES_ARCHIVE',
    },
    branches: [{ id: 'main', label: 'Main Line' }],
  });
}

async function makeAdminCookie(
  clock: ReturnType<typeof createInMemoryServerPorts>['clock'],
  email = 'steward@example.org'
): Promise<string> {
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email,
      role: 'admin',
      display_name: 'Sidney Jones',
    },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

function createFakeBackend(
  overrides?: Partial<{
    readonly supportsSchedule: boolean;
    readonly triggerAccepted: boolean;
    readonly triggerStatus: 'queued' | 'skipped_unchanged' | 'failed';
  }>
): BookPublishingBackend {
  return {
    id: 'fake-ci-backend',
    kind: 'github-actions',
    displayName: 'Fake CI Backend',
    version: '1.0.0',
    capabilities: {
      supportsLiveHealth: true,
      supportsSchedule: overrides?.supportsSchedule ?? true,
      supportsManualTrigger: true,
      supportsDeploymentSync: true,
    },
    async checkForChanges(ctx) {
      return evaluateBookBackendChangeCheck(ctx);
    },
    async triggerBuild(ctx, req) {
      return {
        accepted: overrides?.triggerAccepted ?? true,
        status: overrides?.triggerStatus ?? 'queued',
        runId: 'run-1',
        runUrl: 'https://archive.example.com/runs/1',
        triggeredAt: ctx.nowIso,
        message: `Triggered by ${req?.triggeredBy ?? 'unknown'}`,
      };
    },
    async getSchedule() {
      return {
        supported: overrides?.supportsSchedule ?? true,
        enabled: true,
        cron: '0 3 * * 0',
        timezone: 'UTC',
        description: 'Weekly',
        lastRunAt: null,
        nextRunAt: null,
        source: 'workflow.yml',
      };
    },
    async updateSchedule(_ctx, update) {
      return {
        supported: true,
        enabled: update.enabled,
        cron: update.cron ?? '0 3 * * 0',
        timezone: update.timezone ?? 'UTC',
        description: 'Updated',
        lastRunAt: null,
        nextRunAt: null,
        source: 'workflow.yml',
      };
    },
    async getHealth(ctx) {
      return {
        backendId: 'fake-ci-backend',
        backendKind: 'github-actions',
        status: 'healthy',
        monitored: true,
        summary: 'OK',
        checkedAt: ctx.nowIso,
        contentHashDrift: false,
        pluginVersionDrift: false,
        deployedPluginVersion: ctx.pluginVersion,
        expectedPluginVersion: ctx.pluginVersion,
        currentContentHash: ctx.currentContentHash,
        publishedContentHash: ctx.publishedContentHash,
        lastBuildAt: ctx.lastBuildAt,
        lastBuildStatus: ctx.lastBuildStatus,
        checks: [],
      };
    },
    async inspectSetup(ctx) {
      return {
        backendId: 'fake-ci-backend',
        backendKind: 'github-actions',
        ready: true,
        summary: 'Ready',
        checkedAt: ctx.nowIso,
        checks: [],
      };
    },
    async syncDeployment(ctx, req) {
      return {
        updated: !req.dryRun,
        targetVersion: req.targetVersion,
        previousVersion: ctx.syncedPluginVersion,
        targetResource: 'workflow.yml',
        summary: req.dryRun ? 'Dry run complete' : 'Synced',
        syncedAt: ctx.nowIso,
      };
    },
  };
}

describe('backendControlPlane branch coverage', () => {
  it('handles resolveCachedBookContentHash errors, non-finite revisions, precomputed configHash, and fallback year', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const bundle = await ports.repository.loadActiveSnapshot();
    const archiveBundle = makeEmptyArchiveBundle('2026-06-01T00:00:00.000Z', [
      {
        ...createSyntheticHistoricalPerson({ id: 'p-1', slug: 'sidney-jones', full_name: 'Sidney Jones' }),
        birth_year: 1850,
        death_year: 1920,
        event_count: 0,
        media_count: 0,
        primary_place_id: null,
      },
    ]);
    void bundle;

    const loadBundle = vi.fn(async () => archiveBundle);
    const stateStore = new InMemoryBookPublishingStateStore();
    const saveSpy = vi.spyOn(stateStore, 'saveState');

    // getHeadRevisionId throws -> skips cache save, computes fresh hash
    const throwingRevResult = await resolveCachedBookContentHash({
      repository: {
        async getHeadRevisionId() {
          throw new Error('d1 offline');
        },
      },
      stateStore,
      loadArchiveBundle: loadBundle,
      edition: 'public',
      nowIso: 'not-a-year-at-all',
    });
    expect(throwingRevResult.cacheHit).toBe(false);
    expect(throwingRevResult.currentContentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(saveSpy).not.toHaveBeenCalled();

    // Non-finite headRevisionId -> skips cache save
    const nanRevResult = await resolveCachedBookContentHash({
      repository: {
        async getHeadRevisionId() {
          return asRevisionId(Number.NaN);
        },
      },
      stateStore,
      loadArchiveBundle: loadBundle,
      edition: 'private',
      configHash: await computeBookConfigHash({ siteConfig, referenceYear: 2026 }),
      nowIso: '1800-01-01T00:00:00.000Z',
    });
    expect(nanRevResult.cacheHit).toBe(false);
    expect(saveSpy).not.toHaveBeenCalled();

    // saveState throws -> non-fatal, still returns computed hash
    saveSpy.mockRejectedValueOnce(new Error('disk full'));
    const saveFailResult = await resolveCachedBookContentHash({
      repository: {
        async getHeadRevisionId() {
          return asRevisionId(7);
        },
      },
      stateStore,
      loadArchiveBundle: loadBundle,
      edition: 'public',
      siteConfig,
      nowIso: '2026-06-01T00:00:00.000Z',
    });
    expect(saveFailResult.cacheHit).toBe(false);
    expect(saveFailResult.currentContentHash).toBe(throwingRevResult.currentContentHash);
    expect(saveSpy).toHaveBeenCalledTimes(1);
  });

  it('returns 503 BOOK_BACKEND_NOT_CONFIGURED when no backend plugin is registered', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'steward@example.org',
      role: 'admin',
      display_name: 'Sidney Jones',
      added_by: 'system',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const adminCookie = await makeAdminCookie(ports.clock);

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          {
            id: 'book-publishing-no-backend',
            name: 'No Backend Test Plugin',
            version: '1.0.0',
            status: 'active',
            routes: createBookBackendControlPlaneRoutes({
              pluginVersion: '1.0.0',
              loadArchiveBundle: async () => makeEmptyArchiveBundle(ports.clock.nowIso()),
              resolveBackend: async () => null,
              resolveStateStore: () => new InMemoryBookPublishingStateStore(),
              resolveCiPublishToken: async () => CI_TOKEN,
            }),
          },
        ],
      },
    });

    const checks: Array<[string, string, Record<string, string>, string | undefined]> = [
      ['GET', BOOK_PUBLISHING_BUILD_CHECK_ROUTE, { authorization: `Bearer ${CI_TOKEN}` }, undefined],
      [
        'POST',
        BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE,
        { authorization: `Bearer ${CI_TOKEN}`, 'content-type': 'application/json' },
        '{}',
      ],
      [
        'POST',
        BOOK_PUBLISHING_BACKEND_TRIGGER_ROUTE,
        { cookie: adminCookie, origin: 'https://archive.example.com', 'content-type': 'application/json' },
        '{}',
      ],
      ['GET', BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE, { cookie: adminCookie }, undefined],
      [
        'PUT',
        BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE,
        { cookie: adminCookie, origin: 'https://archive.example.com', 'content-type': 'application/json' },
        '{}',
      ],
      ['GET', BOOK_PUBLISHING_BACKEND_HEALTH_ROUTE, { cookie: adminCookie }, undefined],
      ['GET', BOOK_PUBLISHING_BACKEND_SETUP_ROUTE, { cookie: adminCookie }, undefined],
      [
        'POST',
        BOOK_PUBLISHING_BACKEND_SYNC_ROUTE,
        { cookie: adminCookie, origin: 'https://archive.example.com', 'content-type': 'application/json' },
        '{}',
      ],
    ];

    for (const [method, path, headers, body] of checks) {
      const res = await server.fetch(
        new Request(`https://archive.example.com${path}`, {
          method,
          headers,
          ...(body !== undefined ? { body } : {}),
        })
      );
      expect(res.status, `${method} ${path}`).toBe(503);
      const json = (await res.json()) as { error: { code: string } };
      expect(json.error.code).toBe('BOOK_BACKEND_NOT_CONFIGURED');
    }
  });

  it('handles CI media base path, malformed encoding, invalid prefix, MIME inference, and non-image fail-closed', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.mediaStore.put({
      key: 'media/photo.png',
      body: new Uint8Array([137, 80, 78, 71]).buffer,
      contentType: '',
    });
    await ports.mediaStore.put({
      key: 'sources/scan.webp',
      body: new Uint8Array([82, 73, 70, 70]).buffer,
      contentType: '',
    });
    await ports.mediaStore.put({
      key: 'media/doc.pdf',
      body: new Uint8Array([37, 80, 68, 70]).buffer,
      contentType: 'application/pdf',
    });
    await ports.mediaStore.put({
      key: 'media/unknown.bin',
      body: new Uint8Array([0, 1, 2, 3]).buffer,
      contentType: '',
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: createFakeBackend(),
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });
    const ciHeaders = { authorization: `Bearer ${CI_TOKEN}` };

    // Base route without key -> 404
    const baseRes = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_CI_MEDIA_ROUTE}`, { headers: ciHeaders })
    );
    expect(baseRes.status).toBe(404);
    expect(baseRes.headers.get('x-kinloom-ci-media')).toBe('1');

    // Malformed percent encoding -> 400
    const badEnc = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/media/%E0%A4%A`, {
        headers: ciHeaders,
      })
    );
    expect(badEnc.status).toBe(400);
    expect(((await badEnc.json()) as { error: { code: string } }).error.code).toBe('INVALID_MEDIA_KEY');

    // Disallowed root prefix -> 400
    const badPrefix = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/other/photo.png`, {
        headers: ciHeaders,
      })
    );
    expect(badPrefix.status).toBe(400);

    // Non-image MIME -> 404 fail closed
    const pdfRes = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/media/doc.pdf`, {
        headers: ciHeaders,
      })
    );
    expect(pdfRes.status).toBe(404);

    // Unknown extension + empty contentType -> 404 fail closed
    const unknownRes = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/media/unknown.bin`, {
        headers: ciHeaders,
      })
    );
    expect(unknownRes.status).toBe(404);

    // Missing object -> 404
    const missingRes = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/media/missing.jpg`, {
        headers: ciHeaders,
      })
    );
    expect(missingRes.status).toBe(404);

    // Infers MIME from extension when stored contentType is empty
    const pngRes = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/media/photo.png`, {
        headers: ciHeaders,
      })
    );
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-type')).toBe('image/png');
    expect(pngRes.headers.get('x-kinloom-ci-media')).toBe('1');

    // Allows sources/ prefix image
    const srcRes = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/sources/scan.webp`, {
        headers: ciHeaders,
      })
    );
    expect(srcRes.status).toBe(200);
    expect(srcRes.headers.get('content-type')).toBe('image/webp');
  });

  it('cancels unread ReadableStream body when BOOK_PUBLISHING_CI_MEDIA_ROUTE fails closed on non-image MIME', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    let cancelled = false;
    const streamBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
      },
      cancel() {
        cancelled = true;
      },
    });
    const getSpy = vi.spyOn(ports.mediaStore, 'get').mockResolvedValueOnce({
      key: 'media/report.pdf',
      contentType: 'application/pdf',
      sizeBytes: 4,
      body: streamBody,
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: createFakeBackend(),
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });

    const res = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_CI_MEDIA_ROUTE}/media/report.pdf`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(res.status).toBe(404);
    expect(getSpy).toHaveBeenCalledWith('media/report.pdf');
    expect(cancelled).toBe(true);
  });

  it('validates single-artifact PUT headers, body presence, storage size mismatch, and empty stored object cleanup', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const deleteSpy = vi.fn(async () => undefined);
    const origHead = ports.mediaStore.head.bind(ports.mediaStore);
    const headSpy = vi.spyOn(ports.mediaStore, 'head').mockImplementation(origHead);

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        mediaStore: {
          ...ports.mediaStore,
          put: ports.mediaStore.put.bind(ports.mediaStore),
          get: ports.mediaStore.get.bind(ports.mediaStore),
          head: headSpy,
          delete: deleteSpy,
        },
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: createFakeBackend(),
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });
    const baseQuery = `contentHash=${encodeURIComponent(SAMPLE_HASH)}&filename=jones-v1.pdf`;
    const auth = { authorization: `Bearer ${CI_TOKEN}` };

    // Invalid contentHash
    const badHash = await server.fetch(
      new Request(
        `https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?contentHash=bad&filename=jones-v1.pdf`,
        {
          method: 'PUT',
          headers: { ...auth, 'content-type': 'application/pdf' },
          body: new Uint8Array([1, 2]),
        }
      )
    );
    expect(badHash.status).toBe(400);

    // Wrong Content-Type
    const badType = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?${baseQuery}`, {
        method: 'PUT',
        headers: { ...auth, 'content-type': 'application/zip' },
        body: new Uint8Array([1, 2]),
      })
    );
    expect(badType.status).toBe(400);
    expect(((await badType.json()) as { error: { code: string } }).error.code).toBe('INVALID_CONTENT_TYPE');

    // Invalid Content-Length formats
    for (const badLen of ['abc', '0', '-10']) {
      const res = await server.fetch(
        new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?${baseQuery}`, {
          method: 'PUT',
          headers: { ...auth, 'content-type': 'application/pdf', 'content-length': badLen },
          body: new Uint8Array([1, 2]),
        })
      );
      expect(res.status, `content-length=${badLen}`).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_CONTENT_LENGTH');
    }

    // Oversized Content-Length -> 413
    const tooLarge = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?${baseQuery}`, {
        method: 'PUT',
        headers: {
          ...auth,
          'content-type': 'application/pdf',
          'content-length': String(46 * 1024 * 1024),
        },
        body: new Uint8Array([1, 2]),
      })
    );
    expect(tooLarge.status).toBe(413);
    expect(((await tooLarge.json()) as { error: { code: string } }).error.code).toBe('UPLOAD_TOO_LARGE');

    // Invalid x-kinloom-sha256
    const badSha = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?${baseQuery}`, {
        method: 'PUT',
        headers: { ...auth, 'content-type': 'application/pdf', 'x-kinloom-sha256': 'not-a-sha' },
        body: new Uint8Array([1, 2]),
      })
    );
    expect(badSha.status).toBe(400);
    expect(((await badSha.json()) as { error: { code: string } }).error.code).toBe('INVALID_UPLOAD_SHA256');

    // Null body -> 400 EMPTY_UPLOAD_BODY
    const emptyBody = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?${baseQuery}`, {
        method: 'PUT',
        headers: { ...auth, 'content-type': 'application/pdf' },
      })
    );
    expect(emptyBody.status).toBe(400);
    expect(((await emptyBody.json()) as { error: { code: string } }).error.code).toBe('EMPTY_UPLOAD_BODY');

    // Stored object reported empty by head -> deletes and returns 400
    headSpy.mockResolvedValueOnce({ exists: false });
    const storedEmpty = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?${baseQuery}`, {
        method: 'PUT',
        headers: { ...auth, 'content-type': 'application/pdf' },
        body: new Uint8Array([37, 80, 68, 70]),
      })
    );
    expect(storedEmpty.status).toBe(400);
    expect(((await storedEmpty.json()) as { error: { code: string } }).error.code).toBe('EMPTY_UPLOAD_BODY');
    expect(deleteSpy).toHaveBeenCalledTimes(1);

    // Content-Length mismatch -> 400 UPLOAD_SIZE_MISMATCH
    const sizeMismatch = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?${baseQuery}`, {
        method: 'PUT',
        headers: { ...auth, 'content-type': 'application/pdf', 'content-length': '999' },
        body: new Uint8Array([37, 80, 68, 70]),
      })
    );
    expect(sizeMismatch.status).toBe(400);
    expect(((await sizeMismatch.json()) as { error: { code: string } }).error.code).toBe(
      'UPLOAD_SIZE_MISMATCH'
    );

    // Valid PUT with uppercase sha256: prefix normalized to lowercase
    const okRes = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?${baseQuery}`, {
        method: 'PUT',
        headers: {
          ...auth,
          'content-type': 'application/pdf',
          'x-kinloom-sha256': `SHA256:${SAMPLE_HEX.toUpperCase()}`,
          'content-length': '4',
        },
        body: new Uint8Array([37, 80, 68, 70]),
      })
    );
    expect(okRes.status).toBe(201);
    expect(await okRes.json()).toEqual({
      ok: true,
      r2Key: `books/${'a'.repeat(16)}/jones-v1.pdf`,
      byteLength: 4,
      sha256: `sha256:${SAMPLE_HEX}`,
    });

    // Whitespace-only optional headers treated as absent
    const wsHeadersRes = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_UPLOAD_ROUTE}?${baseQuery}`, {
        method: 'PUT',
        headers: {
          ...auth,
          'content-type': 'application/pdf',
          'x-kinloom-sha256': '   ',
          'content-length': '   ',
        },
        body: new Uint8Array([37, 80, 68, 70]),
      })
    );
    expect(wsHeadersRes.status).toBe(201);
    const wsJson = (await wsHeadersRes.json()) as { sha256?: string };
    expect(wsJson.sha256).toBeUndefined();
  });

  it('returns 501 MULTIPART_UNSUPPORTED and validates multipart start/part/complete/abort edge cases', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const minimalStore = {
      get: basePorts.mediaStore.get.bind(basePorts.mediaStore),
      put: basePorts.mediaStore.put.bind(basePorts.mediaStore),
      head: basePorts.mediaStore.head.bind(basePorts.mediaStore),
    };

    const unsupportedServer = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...basePorts,
        mediaStore: minimalStore,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: createFakeBackend(),
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });
    const authJson = { authorization: `Bearer ${CI_TOKEN}`, 'content-type': 'application/json' };
    const partQuery = `contentHash=${encodeURIComponent(SAMPLE_HASH)}&filename=jones-bundle.zip&uploadId=up-1&partNumber=1`;

    // 501 on all 4 multipart endpoints when store lacks multipart methods
    expect(
      (
        await unsupportedServer.fetch(
          new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE}`, {
            method: 'POST',
            headers: authJson,
            body: JSON.stringify({
              contentHash: SAMPLE_HASH,
              filename: 'jones-bundle.zip',
              contentType: 'application/zip',
            }),
          })
        )
      ).status
    ).toBe(501);
    expect(
      (
        await unsupportedServer.fetch(
          new Request(
            `https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE}?${partQuery}`,
            { method: 'PUT', headers: { authorization: `Bearer ${CI_TOKEN}` }, body: new Uint8Array([1, 2]) }
          )
        )
      ).status
    ).toBe(501);
    expect(
      (
        await unsupportedServer.fetch(
          new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE}`, {
            method: 'POST',
            headers: authJson,
            body: JSON.stringify({
              contentHash: SAMPLE_HASH,
              filename: 'jones-bundle.zip',
              uploadId: 'up-1',
              parts: [{ partNumber: 1, etag: 'etag-1' }],
            }),
          })
        )
      ).status
    ).toBe(501);
    expect(
      (
        await unsupportedServer.fetch(
          new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE}`, {
            method: 'POST',
            headers: authJson,
            body: JSON.stringify({
              contentHash: SAMPLE_HASH,
              filename: 'jones-bundle.zip',
              uploadId: 'up-1',
            }),
          })
        )
      ).status
    ).toBe(501);

    // Multipart-capable store validation errors + complete missing 500
    const mpPorts = createInMemoryServerPorts(siteConfig);
    const mpServer = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...mpPorts,
        mediaStore: {
          get: mpPorts.mediaStore.get.bind(mpPorts.mediaStore),
          put: mpPorts.mediaStore.put.bind(mpPorts.mediaStore),
          head: async () => ({ exists: false }),
          createMultipartUpload: async (key) => ({ uploadId: 'up-9', key }),
          uploadMultipartPart: async (_key, _uploadId, partNumber) => ({ partNumber, etag: 'e1' }),
          completeMultipartUpload: async () => undefined,
          abortMultipartUpload: async () => undefined,
        },
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: createFakeBackend(),
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });

    // start: contentType mismatch for .epub
    expect(
      (
        await mpServer.fetch(
          new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_START_ROUTE}`, {
            method: 'POST',
            headers: authJson,
            body: JSON.stringify({
              contentHash: SAMPLE_HASH,
              filename: 'jones.epub',
              contentType: 'application/pdf',
            }),
          })
        )
      ).status
    ).toBe(400);

    // part: invalid uploadId / partNumber / oversized / empty body
    for (const q of [
      `contentHash=${encodeURIComponent(SAMPLE_HASH)}&filename=jones.epub&partNumber=1`,
      `contentHash=${encodeURIComponent(SAMPLE_HASH)}&filename=jones.epub&uploadId=up-9&partNumber=0`,
      `contentHash=${encodeURIComponent(SAMPLE_HASH)}&filename=jones.epub&uploadId=up-9&partNumber=10001`,
      `contentHash=${encodeURIComponent(SAMPLE_HASH)}&filename=jones.epub&uploadId=up-9&partNumber=abc`,
    ]) {
      expect(
        (
          await mpServer.fetch(
            new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE}?${q}`, {
              method: 'PUT',
              headers: { authorization: `Bearer ${CI_TOKEN}` },
              body: new Uint8Array([1]),
            })
          )
        ).status
      ).toBe(400);
    }

    const mpTooLarge = await mpServer.fetch(
      new Request(
        `https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE}?${partQuery}`,
        {
          method: 'PUT',
          headers: { authorization: `Bearer ${CI_TOKEN}`, 'content-length': String(31 * 1024 * 1024) },
          body: new Uint8Array([1]),
        }
      )
    );
    expect(mpTooLarge.status).toBe(413);

    const mpEmpty = await mpServer.fetch(
      new Request(
        `https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_PART_ROUTE}?${partQuery}`,
        { method: 'PUT', headers: { authorization: `Bearer ${CI_TOKEN}` } }
      )
    );
    expect(mpEmpty.status).toBe(400);

    // complete: invalid payload -> 400
    expect(
      (
        await mpServer.fetch(
          new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE}`, {
            method: 'POST',
            headers: authJson,
            body: JSON.stringify({
              contentHash: SAMPLE_HASH,
              filename: 'jones-bundle.zip',
              uploadId: 'up-9',
              parts: [],
            }),
          })
        )
      ).status
    ).toBe(400);

    // complete: head returns missing after complete -> 500 MULTIPART_COMPLETE_MISSING
    const completeMissing = await mpServer.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_COMPLETE_ROUTE}`, {
        method: 'POST',
        headers: authJson,
        body: JSON.stringify({
          contentHash: SAMPLE_HASH,
          filename: 'jones-bundle.zip',
          uploadId: 'up-9',
          parts: [{ partNumber: 1, etag: 'e1' }],
        }),
      })
    );
    expect(completeMissing.status).toBe(500);
    expect(((await completeMissing.json()) as { error: { code: string } }).error.code).toBe(
      'MULTIPART_COMPLETE_MISSING'
    );

    // abort: invalid payload -> 400
    expect(
      (
        await mpServer.fetch(
          new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_MULTIPART_ABORT_ROUTE}`, {
            method: 'POST',
            headers: authJson,
            body: JSON.stringify({
              contentHash: 'bad',
              filename: 'jones-bundle.zip',
              uploadId: '',
            }),
          })
        )
      ).status
    ).toBe(400);
  });

  it('validates publish schema rules, preuploaded failures, download volume routing, and filename sanitization', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const stateStore = new InMemoryBookPublishingStateStore();
    const backend = createFakeBackend();
    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          {
            id: 'book-publishing-control-plane-test',
            name: 'Control Plane Test Plugin',
            version: '1.0.0',
            status: 'active',
            routes: createBookBackendControlPlaneRoutes({
              pluginVersion: '1.0.0',
              loadArchiveBundle: async () => makeEmptyArchiveBundle(ports.clock.nowIso()),
              resolveBackend: async () => backend,
              resolveStateStore: () => stateStore,
              resolveCiPublishToken: async () => CI_TOKEN,
            }),
          },
        ],
      },
    });
    const authJson = { authorization: `Bearer ${CI_TOKEN}`, 'content-type': 'application/json' };

    const invalidPublishPayloads: unknown[] = [
      // epub-bundle with wrong kind
      {
        contentHash: SAMPLE_HASH,
        totalPeople: 1,
        totalVolumes: 1,
        artifacts: [
          {
            artifactId: 'b1',
            format: 'epub-bundle',
            kind: 'epub',
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'Bundle',
            filename: 'all.zip',
            contentType: 'application/zip',
            contentBase64: btoa('PK'),
          },
        ],
      },
      // epub-bundle with volumeNumber 2
      {
        contentHash: SAMPLE_HASH,
        totalPeople: 1,
        totalVolumes: 1,
        artifacts: [
          {
            artifactId: 'b2',
            format: 'epub-bundle',
            kind: 'epub-bundle',
            volumeNumber: 2,
            totalVolumes: 2,
            volumeTitle: 'Bundle',
            filename: 'all.zip',
            contentType: 'application/zip',
            contentBase64: btoa('PK'),
          },
        ],
      },
      // epub with wrong kind
      {
        contentHash: SAMPLE_HASH,
        totalPeople: 1,
        totalVolumes: 1,
        artifacts: [
          {
            artifactId: 'e1',
            format: 'epub',
            kind: 'interior',
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'V1',
            filename: 'v1.epub',
            contentType: 'application/epub+zip',
            contentBase64: btoa('PK'),
          },
        ],
      },
      // pdf with kind epub
      {
        contentHash: SAMPLE_HASH,
        totalPeople: 1,
        totalVolumes: 1,
        artifacts: [
          {
            artifactId: 'p1',
            format: 'portrait-pdf',
            kind: 'epub',
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'V1',
            filename: 'v1.pdf',
            contentType: 'application/pdf',
            contentBase64: btoa('%PDF'),
          },
        ],
      },
      // volumeNumber > totalVolumes
      {
        contentHash: SAMPLE_HASH,
        totalPeople: 1,
        totalVolumes: 1,
        artifacts: [
          {
            artifactId: 'p2',
            format: 'portrait-pdf',
            kind: 'interior',
            volumeNumber: 2,
            totalVolumes: 1,
            volumeTitle: 'V2',
            filename: 'v2.pdf',
            contentType: 'application/pdf',
            contentBase64: btoa('%PDF'),
          },
        ],
      },
      // unsafe coverPreviewUrl
      {
        contentHash: SAMPLE_HASH,
        totalPeople: 1,
        totalVolumes: 1,
        artifacts: [
          {
            artifactId: 'p3',
            format: 'portrait-pdf',
            kind: 'interior',
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'V1',
            filename: 'v1.pdf',
            contentType: 'application/pdf',
            coverPreviewUrl: 'https://evil.example/cover.png',
            contentBase64: btoa('%PDF'),
          },
        ],
      },
    ];

    for (const payload of invalidPublishPayloads) {
      const res = await server.fetch(
        new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
          method: 'POST',
          headers: authJson,
          body: JSON.stringify(payload),
        })
      );
      expect(res.status).toBe(400);
    }

    // preuploaded missing artifact -> 400 PREUPLOADED_ARTIFACT_MISSING
    const preMissing = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: authJson,
        body: JSON.stringify({
          contentHash: SAMPLE_HASH,
          totalPeople: 2,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'pre-1',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'V1',
              filename: 'missing-pre.pdf',
              contentType: 'application/pdf',
              preuploaded: true,
              byteLength: 10,
              sha256: `sha256:${SAMPLE_HEX}`,
            },
          ],
        }),
      })
    );
    expect(preMissing.status).toBe(400);
    expect(((await preMissing.json()) as { error: { code: string } }).error.code).toBe(
      'PREUPLOADED_ARTIFACT_MISSING'
    );

    // preuploaded size mismatch -> 400 PREUPLOADED_ARTIFACT_SIZE_MISMATCH
    await ports.mediaStore.put({
      key: `books/${'a'.repeat(16)}/sized-pre.pdf`,
      body: new Uint8Array([1, 2, 3, 4]).buffer,
      contentType: 'application/pdf',
      sha256: asSha256Hex(SAMPLE_HEX),
    });
    const preMismatch = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: authJson,
        body: JSON.stringify({
          contentHash: SAMPLE_HASH,
          totalPeople: 2,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'pre-2',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'V1',
              filename: 'sized-pre.pdf',
              contentType: 'application/pdf',
              preuploaded: true,
              byteLength: 99,
              sha256: `sha256:${SAMPLE_HEX}`,
            },
          ],
        }),
      })
    );
    expect(preMismatch.status).toBe(400);
    expect(((await preMismatch.json()) as { error: { code: string } }).error.code).toBe(
      'PREUPLOADED_ARTIFACT_SIZE_MISMATCH'
    );

    // Valid publish with epub volumes + epub-bundle + whitespace-padded base64 + optional metadata
    const validPublish = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: authJson,
        body: JSON.stringify({
          contentHash: SAMPLE_HASH,
          totalPeople: 4,
          totalVolumes: 2,
          publishedBy: 'ci-runner',
          artifacts: [
            {
              artifactId: 'epub-v1',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 1,
              totalVolumes: 2,
              volumeTitle: 'Volume I',
              filename: 'jones-v1.epub',
              contentType: 'application/epub+zip',
              kindleCompatible: true,
              coverPreviewUrl: '/media/cover.png',
              chapterSummaries: [{ chapterNumber: 1, title: 'Origins', startPage: 1, endPage: 12 }],
              contentBase64: `${btoa('EPUB-V1')}\n`,
            },
            {
              artifactId: 'epub-v2',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 2,
              totalVolumes: 2,
              volumeTitle: 'Volume II',
              filename: 'jones-v2.epub',
              contentType: 'application/epub+zip',
              contentBase64: btoa('EPUB-V2'),
            },
            {
              artifactId: 'bundle-all',
              format: 'epub-bundle',
              kind: 'epub-bundle',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'All EPUB Volumes',
              filename: 'jones-all.zip',
              contentType: 'application/zip',
              epubVolumeCount: 2,
              contentBase64: btoa('ZIP-ALL'),
            },
          ],
        }),
      })
    );
    expect(validPublish.status).toBe(201);
    const pubJson = (await validPublish.json()) as {
      manifest: { epubTotalVolumes?: number; artifacts: Array<{ r2Key: string }> };
    };
    expect(pubJson.manifest.epubTotalVolumes).toBe(2);

    // Download invalid volume query -> 400
    for (const vol of ['abc', '0', '-2']) {
      const badVol = await server.fetch(
        new Request(
          `https://archive.example.com${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub?volume=${vol}`
        )
      );
      expect(badVol.status).toBe(400);
      expect(((await badVol.json()) as { error: { code: string } }).error.code).toBe('INVALID_VOLUME_NUMBER');
    }

    // Download fallback: `epub` -> vol 1; `epub-complete?volume=2` -> vol 2; `epub-v1?volume=2` -> vol 2; `epub-bundle` -> zip
    const dlEpubDefault = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub`)
    );
    expect(dlEpubDefault.status).toBe(200);
    expect(await dlEpubDefault.text()).toBe('EPUB-V1');

    const dlEpubComplete = await server.fetch(
      new Request(
        `https://archive.example.com${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub-complete?volume=2`
      )
    );
    expect(dlEpubComplete.status).toBe(200);
    expect(await dlEpubComplete.text()).toBe('EPUB-V2');

    const dlEpubSwitch = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub-v1?volume=2`)
    );
    expect(dlEpubSwitch.status).toBe(200);
    expect(await dlEpubSwitch.text()).toBe('EPUB-V2');

    const dlZip = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub-bundle`)
    );
    expect(dlZip.status).toBe(200);
    expect(dlZip.headers.get('content-type')).toBe('application/zip');
    expect(dlZip.headers.get('content-disposition')).toBe('attachment; filename="jones-all.zip"');

    // Legacy manifest with unsafe filename -> sanitized fallback stem `book.pdf`
    const legacyKey = `books/${'a'.repeat(16)}/legacy.pdf`;
    await ports.mediaStore.put({
      key: legacyKey,
      body: new Uint8Array([37, 80, 68, 70]).buffer,
      contentType: 'application/pdf',
    });
    await stateStore.saveState({
      manifest: {
        contentHash: SAMPLE_HASH,
        engineVersion: '2.0.0',
        irSchemaVersion: '2.0.0',
        edition: 'public',
        publishedAt: ports.clock.nowIso(),
        publishedBy: 'legacy',
        backendKind: 'github-actions',
        totalPeople: 1,
        totalVolumes: 1,
        artifacts: [
          {
            artifactId: 'legacy-bad-name',
            format: 'portrait-pdf',
            kind: 'interior',
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'Legacy',
            filename: '../!!!.pdf',
            contentType: 'application/pdf',
            byteLength: 4,
            sha256: SAMPLE_HASH,
            r2Key: legacyKey,
          },
        ],
      },
      updatedAt: ports.clock.nowIso(),
    });
    const dlLegacy = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/legacy-bad-name`)
    );
    expect(dlLegacy.status).toBe(200);
    expect(dlLegacy.headers.get('content-disposition')).toBe('inline; filename="book.pdf"');
  });

  it('handles admin trigger/schedule/sync defaults, dryRun, 409 unsupported schedule, and 400 malformed JSON', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'alex@example.com',
      role: 'admin',
      display_name: 'Alex Garcia',
      added_by: 'system',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const adminCookie = await makeAdminCookie(ports.clock, 'alex@example.com');
    const stateStore = new InMemoryBookPublishingStateStore();
    const saveSpy = vi.spyOn(stateStore, 'saveState');
    const adminBackend = createFakeBackend({
      supportsSchedule: false,
      triggerAccepted: false,
      triggerStatus: 'skipped_unchanged',
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          {
            id: 'book-publishing-admin-test',
            name: 'Admin Control Plane Test Plugin',
            version: '1.0.0',
            status: 'active',
            routes: createBookBackendControlPlaneRoutes({
              pluginVersion: '1.0.0',
              loadArchiveBundle: async () => makeEmptyArchiveBundle(ports.clock.nowIso()),
              resolveBackend: async () => adminBackend,
              resolveStateStore: () => stateStore,
              resolveCiPublishToken: async () => CI_TOKEN,
            }),
          },
        ],
      },
    });
    const headers = {
      cookie: adminCookie,
      origin: 'https://archive.example.com',
      'content-type': 'application/json',
    };

    // Empty trigger body -> default { force: false }; accepted: false -> HTTP 200
    const triggerEmpty = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_BACKEND_TRIGGER_ROUTE}`, {
        method: 'POST',
        headers,
        body: '   ',
      })
    );
    expect(triggerEmpty.status).toBe(200);
    expect(await triggerEmpty.json()).toMatchObject({
      accepted: false,
      status: 'skipped_unchanged',
      message: 'Triggered by alex@example.com',
    });

    // Malformed trigger JSON -> 400 INVALID_TRIGGER_REQUEST
    const triggerBad = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_BACKEND_TRIGGER_ROUTE}`, {
        method: 'POST',
        headers,
        body: '{invalid',
      })
    );
    expect(triggerBad.status).toBe(400);
    expect(((await triggerBad.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_TRIGGER_REQUEST'
    );

    // PUT schedule when backend does not support schedule -> 409 SCHEDULE_UNSUPPORTED
    const schedUnsupported = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ enabled: true }),
      })
    );
    expect(schedUnsupported.status).toBe(409);
    expect(((await schedUnsupported.json()) as { error: { code: string } }).error.code).toBe(
      'SCHEDULE_UNSUPPORTED'
    );

    // Sync dryRun -> does NOT persist syncedPluginVersion
    saveSpy.mockClear();
    const syncDryRun = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_BACKEND_SYNC_ROUTE}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ dryRun: true }),
      })
    );
    expect(syncDryRun.status).toBe(200);
    expect(await syncDryRun.json()).toMatchObject({ updated: false, summary: 'Dry run complete' });
    // saveState may be called once for hash cache, never with syncedPluginVersion
    expect(saveSpy.mock.calls.some(([patch]) => 'syncedPluginVersion' in patch)).toBe(false);

    // Empty sync body -> uses defaults and saves syncedPluginVersion
    saveSpy.mockClear();
    const syncDefault = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_BACKEND_SYNC_ROUTE}`, {
        method: 'POST',
        headers,
        body: '',
      })
    );
    expect(syncDefault.status).toBe(200);
    expect(saveSpy.mock.calls.some(([patch]) => 'syncedPluginVersion' in patch)).toBe(true);

    // Malformed sync JSON -> 400 INVALID_SYNC_REQUEST
    const syncBad = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_BACKEND_SYNC_ROUTE}`, {
        method: 'POST',
        headers,
        body: '{oops',
      })
    );
    expect(syncBad.status).toBe(400);
    expect(((await syncBad.json()) as { error: { code: string } }).error.code).toBe('INVALID_SYNC_REQUEST');
  });

  it('returns 400 INVALID_SCHEDULE_UPDATE on malformed schedule update payload', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'steward@example.org',
      role: 'admin',
      display_name: 'Sidney Jones',
      added_by: 'system',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const adminCookie = await makeAdminCookie(ports.clock);

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: createFakeBackend({ supportsSchedule: true }),
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });

    const badSched = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE}`, {
        method: 'PUT',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ enabled: 'not-a-boolean' }),
      })
    );
    expect(badSched.status).toBe(400);
    expect(((await badSched.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_SCHEDULE_UPDATE'
    );
  });

  it('stops starting new R2 head checks on first PREUPLOADED_ARTIFACT_MISSING or PREUPLOADED_ARTIFACT_SIZE_MISMATCH error', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const stateStore = new InMemoryBookPublishingStateStore();
    const hashPrefix = 'a'.repeat(16);
    const totalArtifacts = 12;

    // Seed artifacts 1..12 except artifact 2 (missing) and give artifact 3 a mismatched size.
    for (let i = 1; i <= totalArtifacts; i += 1) {
      if (i === 2) continue;
      const body = i === 3 ? 'wrong-size' : '12345';
      await basePorts.mediaStore.put({
        key: `books/${hashPrefix}/item-${i}.pdf`,
        body: new TextEncoder().encode(body).buffer,
        contentType: 'application/pdf',
        sha256: asSha256Hex('a'.repeat(64)),
      });
    }

    const headKeysCalled: string[] = [];
    const instrumentedPorts = {
      ...basePorts,
      mediaStore: {
        adapterKind: basePorts.mediaStore.adapterKind,
        get: basePorts.mediaStore.get.bind(basePorts.mediaStore),
        put: basePorts.mediaStore.put.bind(basePorts.mediaStore),
        async head(key: string) {
          headKeysCalled.push(key);
          return basePorts.mediaStore.head(key);
        },
      },
    };

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...instrumentedPorts,
        plugins: [
          {
            id: 'book-publishing-failfast-r2-test',
            name: 'Fail-Fast R2 Test Plugin',
            version: '1.0.0',
            status: 'active',
            routes: createBookBackendControlPlaneRoutes({
              pluginVersion: '1.0.0',
              loadArchiveBundle: async () => makeEmptyArchiveBundle(basePorts.clock.nowIso()),
              resolveBackend: async () => createFakeBackend(),
              resolveStateStore: () => stateStore,
              resolveCiPublishToken: async () => CI_TOKEN,
            }),
          },
        ],
      },
    });

    const makeArtifacts = (indices: readonly number[]) =>
      indices.map((i, idx) => ({
        artifactId: `item-${i}`,
        format: 'portrait-pdf' as const,
        kind: 'interior' as const,
        volumeNumber: idx + 1,
        totalVolumes: indices.length,
        volumeTitle: `Volume ${idx + 1}`,
        filename: `item-${i}.pdf`,
        contentType: 'application/pdf' as const,
        preuploaded: true as const,
        byteLength: 5,
        sha256: SAMPLE_HASH,
      }));

    // 1. Missing artifact 2 triggers PREUPLOADED_ARTIFACT_MISSING and avoids checking all 12 items
    headKeysCalled.length = 0;
    const missingRes = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash: SAMPLE_HASH,
          edition: 'public',
          engineVersion: '2.0.0',
          irSchemaVersion: '2.0.0',
          totalPeople: 1,
          totalVolumes: totalArtifacts,
          publishedBy: 'kinloom-cli',
          artifacts: makeArtifacts(Array.from({ length: totalArtifacts }, (_, i) => i + 1)),
        }),
      })
    );
    expect(missingRes.status).toBe(400);
    expect(((await missingRes.json()) as { error: { code: string } }).error.code).toBe(
      'PREUPLOADED_ARTIFACT_MISSING'
    );
    expect(headKeysCalled.length).toBeLessThan(totalArtifacts);

    // 2. Size mismatch on artifact 3 triggers PREUPLOADED_ARTIFACT_SIZE_MISMATCH and stops scheduling remaining items
    headKeysCalled.length = 0;
    const mismatchIndices = [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const mismatchRes = await server.fetch(
      new Request(`https://archive.example.com${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash: SAMPLE_HASH,
          edition: 'public',
          engineVersion: '2.0.0',
          irSchemaVersion: '2.0.0',
          totalPeople: 1,
          totalVolumes: mismatchIndices.length,
          publishedBy: 'kinloom-cli',
          artifacts: makeArtifacts(mismatchIndices),
        }),
      })
    );
    expect(mismatchRes.status).toBe(400);
    expect(((await mismatchRes.json()) as { error: { code: string } }).error.code).toBe(
      'PREUPLOADED_ARTIFACT_SIZE_MISMATCH'
    );
    expect(headKeysCalled.length).toBeLessThan(mismatchIndices.length);
  });
});
