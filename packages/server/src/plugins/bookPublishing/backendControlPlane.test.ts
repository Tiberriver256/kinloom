import {
  asRevisionId,
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookPublishingBackend,
  evaluateBookBackendChangeCheck,
  parseKinloomConfig,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { createKinloomServer } from '../../http/router.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import { InMemorySiteUpdateAdapter } from '../../services/siteUpdateService.js';
import { createSyntheticHistoricalPerson } from '../../testing/contract/harness.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE,
  BOOK_PUBLISHING_BACKEND_HEALTH_ROUTE,
  BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE,
  BOOK_PUBLISHING_BACKEND_SETUP_ROUTE,
  BOOK_PUBLISHING_BACKEND_SYNC_ROUTE,
  BOOK_PUBLISHING_BACKEND_TRIGGER_ROUTE,
  BOOK_PUBLISHING_BUILD_CHECK_ROUTE,
  BOOK_PUBLISHING_BUNDLE_ROUTE,
  BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE,
  BOOK_PUBLISHING_PREBUILT_ROUTE,
  createBookPublishingServerPlugin,
  InMemoryBookPublishingStateStore,
  resolveCachedBookContentHash,
  SqlBookPublishingStateStore,
} from '../bookPublishing.js';

const SESSION_SECRET = 'test-book-control-plane-secret-at-least-32-chars!!';
const CI_TOKEN = 'ci-secret-token-for-book-builds-12345';

function makeSiteConfig() {
  return parseKinloomConfig({
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      description: 'Test archive',
      gedcomSourceName: 'ALDER_ARCHIVE',
    },
    branches: [{ id: 'main', label: 'Main Line' }],
  });
}

async function makeSessionCookie(
  email: string,
  role: 'admin' | 'editor',
  clock: ReturnType<typeof createInMemoryServerPorts>['clock']
): Promise<string> {
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email,
      role,
      display_name: role === 'admin' ? 'Site Admin' : 'Family Member',
    },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

function createFakeLiveBackend(): BookPublishingBackend & {
  readonly syncCalls: Array<{ targetVersion: string }>;
  scheduleCron: string;
} {
  let scheduleCron = '0 3 * * 0';
  const syncCalls: Array<{ targetVersion: string }> = [];

  return {
    id: 'fake-github-actions-backend',
    kind: 'github-actions',
    displayName: 'GitHub Actions (Test)',
    version: '0.142.0',
    capabilities: {
      supportsLiveHealth: true,
      supportsSchedule: true,
      supportsManualTrigger: true,
      supportsDeploymentSync: true,
    },
    syncCalls,
    get scheduleCron() {
      return scheduleCron;
    },
    set scheduleCron(v: string) {
      scheduleCron = v;
    },
    async checkForChanges(ctx) {
      return evaluateBookBackendChangeCheck(ctx);
    },
    async triggerBuild(ctx, req) {
      return {
        accepted: true,
        status: 'queued',
        runId: 'run-42',
        runUrl: 'https://github.com/example/archive/actions/runs/42',
        triggeredAt: ctx.nowIso,
        message: `Triggered by ${req?.triggeredBy ?? 'admin'} (force=${Boolean(req?.force)})`,
      };
    },
    async getSchedule() {
      return {
        supported: true,
        enabled: true,
        cron: scheduleCron,
        timezone: 'UTC',
        description: 'Weekly Sunday rebuild',
        lastRunAt: null,
        nextRunAt: null,
        source: '.github/workflows/kinloom-book-publish.yml',
      };
    },
    async updateSchedule(_ctx, update) {
      if (update.cron) scheduleCron = update.cron;
      return {
        supported: true,
        enabled: update.enabled,
        cron: scheduleCron,
        timezone: update.timezone ?? 'UTC',
        description: 'Updated schedule',
        lastRunAt: null,
        nextRunAt: null,
        source: '.github/workflows/kinloom-book-publish.yml',
      };
    },
    async getHealth(ctx) {
      return {
        backendId: 'fake-github-actions-backend',
        backendKind: 'github-actions',
        status: 'healthy',
        monitored: true,
        summary: 'Workflow healthy and ready.',
        checkedAt: ctx.nowIso,
        contentHashDrift:
          ctx.publishedContentHash === null || ctx.publishedContentHash !== ctx.currentContentHash,
        pluginVersionDrift: ctx.syncedPluginVersion !== ctx.pluginVersion,
        deployedPluginVersion: ctx.syncedPluginVersion,
        expectedPluginVersion: ctx.pluginVersion,
        currentContentHash: ctx.currentContentHash,
        publishedContentHash: ctx.publishedContentHash,
        lastBuildAt: ctx.lastBuildAt,
        lastBuildStatus: ctx.lastBuildStatus,
        checks: [{ id: 'workflow', label: 'Workflow file', status: 'pass', detail: 'Present' }],
      };
    },
    async inspectSetup(ctx) {
      return {
        backendId: 'fake-github-actions-backend',
        backendKind: 'github-actions',
        ready: true,
        summary: 'All setup checks pass.',
        checkedAt: ctx.nowIso,
        checks: [{ id: 'token', label: 'GitHub token', status: 'pass', detail: 'Valid' }],
      };
    },
    async syncDeployment(ctx, req) {
      syncCalls.push({ targetVersion: req.targetVersion });
      return {
        updated: true,
        targetVersion: req.targetVersion,
        previousVersion: ctx.syncedPluginVersion,
        targetResource: '.github/workflows/kinloom-book-publish.yml',
        summary: `Synced workflow to v${req.targetVersion}`,
        syncedAt: ctx.nowIso,
      };
    },
  };
}

describe('Book Publishing Backend Control Plane & Auto-Sync', () => {
  it('enforces admin-only RBAC on trigger/schedule/health/setup/sync while allowing members read-only prebuilt access', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const backend = createFakeLiveBackend();
    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: backend,
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });

    await ports.repository.upsertUser({
      email: 'admin@example.com',
      role: 'admin',
      display_name: 'Site Admin',
      added_by: 'system',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    await ports.repository.upsertUser({
      email: 'member@example.com',
      role: 'editor',
      display_name: 'Family Member',
      added_by: 'system',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const memberCookie = await makeSessionCookie('member@example.com', 'editor', ports.clock);
    const adminCookie = await makeSessionCookie('admin@example.com', 'admin', ports.clock);

    // Member cannot trigger builds, read/update schedule, check health, inspect setup, or sync deployment
    for (const [method, path] of [
      ['POST', BOOK_PUBLISHING_BACKEND_TRIGGER_ROUTE],
      ['GET', BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE],
      ['PUT', BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE],
      ['GET', BOOK_PUBLISHING_BACKEND_HEALTH_ROUTE],
      ['GET', BOOK_PUBLISHING_BACKEND_SETUP_ROUTE],
      ['POST', BOOK_PUBLISHING_BACKEND_SYNC_ROUTE],
    ] as const) {
      const res = await server.fetch(
        new Request(`https://archive.example${path}`, {
          method,
          headers: {
            cookie: memberCookie,
            origin: 'https://archive.example',
            ...(method !== 'GET' ? { 'content-type': 'application/json' } : {}),
          },
          ...(method === 'GET' ? {} : { body: JSON.stringify({}) }),
        })
      );
      expect(res.status, `${method} ${path} must reject member`).toBe(403);
    }

    // Anonymous cannot access prebuilt manifest or CI bundle in private mode
    const anonPrebuilt = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_PREBUILT_ROUTE}`)
    );
    expect(anonPrebuilt.status).toBe(401);

    const anonBundle = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUNDLE_ROUTE}`)
    );
    expect(anonBundle.status).toBe(401);

    // Editor session and invalid bearer token are rejected on CI bundle endpoint
    const memberBundle = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUNDLE_ROUTE}`, {
        headers: { cookie: memberCookie },
      })
    );
    expect(memberBundle.status).toBe(401);

    const badCiBundle = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUNDLE_ROUTE}`, {
        headers: { authorization: 'Bearer wrong-token' },
      })
    );
    expect(badCiBundle.status).toBe(401);

    // Valid Book CI Publish bearer token CAN fetch bundle + siteConfig on a private archive
    const ciBundleRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUNDLE_ROUTE}`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(ciBundleRes.status).toBe(200);
    expect(ciBundleRes.headers.get('cache-control')).toBe('private, no-store');
    expect(ciBundleRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const ciBundleJson = (await ciBundleRes.json()) as {
      bundle: { people: unknown[] };
      siteConfig: { site: { title: string; familyName: string } };
    };
    expect(Array.isArray(ciBundleJson.bundle.people)).toBe(true);
    expect(ciBundleJson.siteConfig.site.title).toBe('Alder Family Archive');
    expect(ciBundleJson.siteConfig.site.familyName).toBe('Alder');

    // Admin session CAN also fetch CI bundle endpoint
    const adminBundleRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUNDLE_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(adminBundleRes.status).toBe(200);

    // Member CAN read prebuilt manifest
    const memberPrebuilt = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_PREBUILT_ROUTE}`, {
        headers: { cookie: memberCookie },
      })
    );
    expect(memberPrebuilt.status).toBe(200);
    const prebuiltJson = (await memberPrebuilt.json()) as {
      isUpToDate: boolean;
      manifest: unknown;
    };
    expect(prebuiltJson.isUpToDate).toBe(false);
    expect(prebuiltJson.manifest).toBeNull();

    // Admin CAN inspect schedule, update schedule, trigger, check health, inspect setup, and sync
    const triggerRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BACKEND_TRIGGER_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ force: true }),
      })
    );
    expect(triggerRes.status).toBe(202);

    const updateSchedRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE}`, {
        method: 'PUT',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ enabled: true, cron: '30 4 * * 1' }),
      })
    );
    expect(updateSchedRes.status).toBe(200);
    expect(backend.scheduleCron).toBe('30 4 * * 1');

    const healthRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BACKEND_HEALTH_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { status: string; monitored: boolean };
    expect(health.status).toBe('healthy');
    expect(health.monitored).toBe(true);

    const setupRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BACKEND_SETUP_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(setupRes.status).toBe(200);
    expect(((await setupRes.json()) as { ready: boolean }).ready).toBe(true);

    const syncRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BACKEND_SYNC_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ targetVersion: '0.143.0' }),
      })
    );
    expect(syncRes.status).toBe(200);
    expect(backend.syncCalls).toEqual([{ targetVersion: '0.143.0' }]);
  });

  it('supports CI polling (/build-check), authenticated R2 artifact publishing, and member prebuilt download', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const backend = createFakeLiveBackend();
    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: backend,
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });

    // Rejects invalid CI bearer token
    const badAuth = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`, {
        headers: { authorization: 'Bearer wrong-token' },
      })
    );
    expect(badAuth.status).toBe(401);

    // Valid CI token polls build-check -> needsRebuild: true (never_published)
    const check1 = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(check1.status).toBe(200);
    const check1Json = (await check1.json()) as {
      needsRebuild: boolean;
      reason: string;
      currentContentHash: string;
    };
    expect(check1Json.needsRebuild).toBe(true);
    expect(check1Json.reason).toBe('never_published');

    // CI uploads compiled PDF artifact to R2
    const fakePdfBytes = btoa('%PDF-1.7\n%FakeTypstBook\n');
    const publishRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash: check1Json.currentContentHash,
          totalPeople: 12,
          totalVolumes: 1,
          publishedBy: 'github-actions',
          artifacts: [
            {
              artifactId: 'vol-1-portrait',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Volume I',
              filename: 'alder-vol-1-portrait.pdf',
              contentType: 'application/pdf',
              pageCount: 64,
              contentBase64: fakePdfBytes,
            },
          ],
        }),
      })
    );
    expect(publishRes.status).toBe(201);

    // Next CI poll reports needsRebuild: false (up_to_date)
    const check2 = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(check2.status).toBe(200);
    const check2Json = (await check2.json()) as { needsRebuild: boolean; reason: string };
    expect(check2Json.needsRebuild).toBe(false);
    expect(check2Json.reason).toBe('up_to_date');

    // Public reader downloads the prebuilt PDF from R2
    const downloadRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/vol-1-portrait`)
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('content-type')).toBe('application/pdf');
    expect(await downloadRes.text()).toContain('%PDF-1.7');
  });

  it('automatically syncs external backend deployment when SiteUpdateService applies a new Kinloom version', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const updateAdapter = new InMemorySiteUpdateAdapter({
      currentVersion: '0.142.0',
      supportsLiveApply: true,
      availableRelease: {
        version: '0.143.0',
        tag: 'v0.143.0',
        published_at: '2026-05-01T12:00:00.000Z',
        bump_kind: 'minor',
        summary: 'Updated book publishing engine.',
        highlights: ['Unified Single-IR Typst engine'],
        sha256: null,
        provenance_url: null,
        release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.143.0',
        requires_migrations: [],
        breaking_notes: null,
      },
    });
    const backend = createFakeLiveBackend();
    const syncSpy = vi.spyOn(backend, 'syncDeployment');

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        siteUpdatePort: updateAdapter,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: backend,
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });

    await ports.repository.upsertUser({
      email: 'admin@example.com',
      role: 'admin',
      display_name: 'Site Admin',
      added_by: 'system',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    await ports.repository.upsertUser({
      email: 'member@example.com',
      role: 'editor',
      display_name: 'Family Member',
      added_by: 'system',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const adminCookie = await makeSessionCookie('admin@example.com', 'admin', ports.clock);
    const applyRes = await server.fetch(
      new Request('https://archive.example/api/admin/updates/apply', {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ target_version: '0.143.0', create_backup: false }),
      })
    );
    expect(applyRes.status).toBe(200);
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(backend.syncCalls).toEqual([{ targetVersion: '0.143.0' }]);
  });

  it('persists state through SqlBookPublishingStateStore and falls back cleanly when SQL table is absent', async () => {
    let row: Record<string, unknown> | null = null;
    let tableReady = false;
    const fallback = new InMemoryBookPublishingStateStore();
    const sqlStore = new SqlBookPublishingStateStore(
      {
        adapterKind: 'd1',
        namespace: 'book_publishing',
        async query(_sql, _params, mapper) {
          if (!tableReady) throw new Error('no such table: plugin_book_publishing_state');
          return row ? [mapper(row)] : [];
        },
        async run(_sql, params) {
          if (!tableReady) throw new Error('no such table: plugin_book_publishing_state');
          row = {
            singleton_key: params?.[0],
            published_content_hash: params?.[1],
            published_engine_version: params?.[2],
            synced_plugin_version: params?.[3],
            last_build_status: params?.[4],
            last_build_at: params?.[5],
            manifest_json: params?.[6],
            updated_at: params?.[7],
          };
          return { changes: 1 };
        },
        async first() {
          return null;
        },
        async batch() {
          return [];
        },
      },
      fallback
    );

    // Before migration: delegates cleanly to in-memory fallback
    await sqlStore.saveState({
      syncedPluginVersion: '0.141.0',
      updatedAt: '2026-12-09T01:00:00.000Z',
    });
    expect((await sqlStore.getState())?.syncedPluginVersion).toBe('0.141.0');

    // After migration: writes and reads directly via SQL mapper
    tableReady = true;
    await sqlStore.saveState({
      publishedContentHash: 'sha256:sql123',
      publishedEngineVersion: '2.0.0',
      syncedPluginVersion: '0.142.0',
      lastBuildStatus: 'succeeded',
      lastBuildAt: '2026-12-09T02:00:00.000Z',
      manifest: {
        contentHash: 'sha256:sql123',
        engineVersion: '2.0.0',
        irSchemaVersion: '2.0.0',
        publishedAt: '2026-12-09T02:00:00.000Z',
        publishedBy: 'ci',
        backendKind: 'github-actions',
        totalPeople: 12,
        totalVolumes: 1,
        artifacts: [],
      },
      updatedAt: '2026-12-09T02:00:00.000Z',
    });
    const loaded = await sqlStore.getState();
    expect(loaded?.publishedContentHash).toBe('sha256:sql123');
    expect(loaded?.manifest?.totalPeople).toBe(12);
    expect(sqlStore.adapterKind).toBe('d1');
  });

  it('declares server edition on /build-check, /bundle, and /prebuilt, and rejects private uploads on public sites', async () => {
    const siteConfig = makeSiteConfig();
    const pubPorts = createInMemoryServerPorts(siteConfig);
    const pubServer = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...pubPorts,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: createFakeLiveBackend(),
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });

    const pubCheck = await pubServer.fetch(
      new Request(`https://public.example${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(pubCheck.status).toBe(200);
    expect(((await pubCheck.json()) as { edition: string }).edition).toBe('public');

    const pubBundle = await pubServer.fetch(
      new Request(`https://public.example${BOOK_PUBLISHING_BUNDLE_ROUTE}`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(pubBundle.status).toBe(200);
    expect(((await pubBundle.json()) as { edition: string }).edition).toBe('public');

    // Public site MUST reject private-edition artifact uploads with HTTP 403
    const forbiddenUpload = await pubServer.fetch(
      new Request(`https://public.example${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash: 'sha256:privleak123',
          edition: 'private',
          totalPeople: 4,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'portrait-v1-interior',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Test',
              filename: 'book-portrait-v1.pdf',
              contentType: 'application/pdf',
              contentBase64: Buffer.from('%PDF-1.7\n').toString('base64'),
            },
          ],
        }),
      })
    );
    expect(forbiddenUpload.status).toBe(403);

    // Private site declares edition='private' and persists it onto published manifest
    const privPorts = createInMemoryServerPorts(siteConfig);
    const privServer = createKinloomServer({
      siteConfig,
      mode: 'private',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...privPorts,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: createFakeLiveBackend(),
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });

    const privCheck = await privServer.fetch(
      new Request(`https://private.example${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(privCheck.status).toBe(200);
    expect(((await privCheck.json()) as { edition: string }).edition).toBe('private');

    const privBundle = await privServer.fetch(
      new Request(`https://private.example${BOOK_PUBLISHING_BUNDLE_ROUTE}`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(privBundle.status).toBe(200);
    expect(((await privBundle.json()) as { edition: string }).edition).toBe('private');

    const privUpload = await privServer.fetch(
      new Request(`https://private.example${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash: 'sha256:privok123',
          edition: 'private',
          totalPeople: 4,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'portrait-v1-interior',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Test',
              filename: 'book-portrait-v1.pdf',
              contentType: 'application/pdf',
              contentBase64: Buffer.from('%PDF-1.7\n').toString('base64'),
            },
          ],
        }),
      })
    );
    expect(privUpload.status).toBe(201);
    const privUploadJson = (await privUpload.json()) as { manifest: { edition?: string } };
    expect(privUploadJson.manifest.edition).toBe('private');

    // Public site /prebuilt reports edition='public'
    const pubPrebuilt = await pubServer.fetch(
      new Request(`https://public.example${BOOK_PUBLISHING_PREBUILT_ROUTE}`)
    );
    expect(pubPrebuilt.status).toBe(200);
    expect(((await pubPrebuilt.json()) as { edition: string }).edition).toBe('public');

    // Upload EPUB artifact on private site and test download 200 (EPUB attachment), 404 unknown, and 404 missing-from-storage
    const epubUpload = await privServer.fetch(
      new Request(`https://private.example${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash: 'sha256:privok124',
          edition: 'private',
          totalPeople: 4,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'epub-v1',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Test EPUB',
              filename: 'book.epub',
              contentType: 'application/epub+zip',
              contentBase64: Buffer.from('PK\x03\x04mock-epub').toString('base64'),
            },
          ],
        }),
      })
    );
    expect(epubUpload.status).toBe(201);
    const epubUploadJson = (await epubUpload.json()) as {
      manifest: { artifacts: Array<{ r2Key: string }> };
    };
    const epubR2Key = epubUploadJson.manifest.artifacts[0]!.r2Key;

    await privPorts.repository.upsertUser({
      email: 'admin@example.com',
      role: 'admin',
      display_name: 'Admin',
      added_by: 'system',
      added_at: privPorts.clock.nowIso(),
      last_login_at: null,
    });
    const privAdminCookie = await makeSessionCookie('admin@example.com', 'admin', privPorts.clock);

    const epubDl = await privServer.fetch(
      new Request(`https://private.example${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub-v1`, {
        headers: { cookie: privAdminCookie },
      })
    );
    expect(epubDl.status).toBe(200);
    expect(epubDl.headers.get('content-disposition')).toContain('attachment; filename="book.epub"');

    const missingEntryDl = await privServer.fetch(
      new Request(`https://private.example${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/no-such-id`, {
        headers: { cookie: privAdminCookie },
      })
    );
    expect(missingEntryDl.status).toBe(404);

    await privPorts.mediaStore.delete(epubR2Key);
    const missingBlobDl = await privServer.fetch(
      new Request(`https://private.example${BOOK_PUBLISHING_PREBUILT_DOWNLOAD_ROUTE}/epub-v1`, {
        headers: { cookie: privAdminCookie },
      })
    );
    expect(missingBlobDl.status).toBe(404);

    // Invalid trigger / schedule / sync JSON payloads and dryRun sync
    const badTrigger = await privServer.fetch(
      new Request(`https://private.example${BOOK_PUBLISHING_BACKEND_TRIGGER_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: privAdminCookie,
          origin: 'https://private.example',
          'content-type': 'application/json',
        },
        body: '{invalid-json',
      })
    );
    expect(badTrigger.status).toBe(400);

    const badSched = await privServer.fetch(
      new Request(`https://private.example${BOOK_PUBLISHING_BACKEND_SCHEDULE_ROUTE}`, {
        method: 'PUT',
        headers: {
          cookie: privAdminCookie,
          origin: 'https://private.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ enabled: 'not-a-boolean' }),
      })
    );
    expect(badSched.status).toBe(400);

    const badSync = await privServer.fetch(
      new Request(`https://private.example${BOOK_PUBLISHING_BACKEND_SYNC_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: privAdminCookie,
          origin: 'https://private.example',
          'content-type': 'application/json',
        },
        body: '{invalid-sync',
      })
    );
    expect(badSync.status).toBe(400);

    const dryRunSync = await privServer.fetch(
      new Request(`https://private.example${BOOK_PUBLISHING_BACKEND_SYNC_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: privAdminCookie,
          origin: 'https://private.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ dryRun: true }),
      })
    );
    expect(dryRunSync.status).toBe(200);
  });

  it('caches content hashes across /build-check, /prebuilt, and /backend/health at the same head_revision_id and invalidates on archive edits', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const snapshotSpy = vi.spyOn(ports.repository, 'loadActiveSnapshot');
    const backend = createFakeLiveBackend();
    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: backend,
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });

    await ports.repository.upsertUser({
      email: 'admin@example.com',
      role: 'admin',
      display_name: 'Site Admin',
      added_by: 'system',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const adminCookie = await makeSessionCookie('admin@example.com', 'admin', ports.clock);

    // 1. Cold call to /build-check loads snapshot once and populates the revision cache
    const check1 = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(check1.status).toBe(200);
    const check1Json = (await check1.json()) as { currentContentHash: string };
    expect(snapshotSpy).toHaveBeenCalledTimes(1);

    // 2. Repeated calls to /build-check, /prebuilt, and /backend/health at the same head_revision_id hit cache
    const check2 = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(check2.status).toBe(200);
    expect(((await check2.json()) as { currentContentHash: string }).currentContentHash).toBe(
      check1Json.currentContentHash
    );

    const prebuiltRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_PREBUILT_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(prebuiltRes.status).toBe(200);
    expect(((await prebuiltRes.json()) as { currentContentHash: string }).currentContentHash).toBe(
      check1Json.currentContentHash
    );

    const health1Res = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BACKEND_HEALTH_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(health1Res.status).toBe(200);
    expect(((await health1Res.json()) as { currentContentHash: string }).currentContentHash).toBe(
      check1Json.currentContentHash
    );
    expect(snapshotSpy).toHaveBeenCalledTimes(1);

    // 3. Publish current hash so health reports no drift, then commit an archive edit (increment head_revision_id)
    const publishRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${CI_TOKEN}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contentHash: check1Json.currentContentHash,
          edition: 'private',
          totalPeople: 1,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'vol-1',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Volume I',
              filename: 'book.pdf',
              contentType: 'application/pdf',
              contentBase64: Buffer.from('%PDF-1.7\n').toString('base64'),
            },
          ],
        }),
      })
    );
    expect(publishRes.status).toBe(201);

    const headBeforeEdit = await ports.repository.getHeadRevisionId();
    const sidney = createSyntheticHistoricalPerson({
      id: 'per_sidney',
      slug: 'sidney-jones-1870',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
    });
    const createRes = await server.fetch(
      new Request('https://archive.example/api/entities/person', {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          entity_id: sidney.id,
          data: sidney,
          summary: 'Add synthetic ancestor Sidney Jones',
          has_primary_source: false,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    expect(await ports.repository.getHeadRevisionId()).toBeGreaterThan(headBeforeEdit);

    // 4. Health check invalidates cache, recomputes once, persists new hash, and reports contentHashDrift: true
    const healthAfterEdit = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BACKEND_HEALTH_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(healthAfterEdit.status).toBe(200);
    const healthAfterJson = (await healthAfterEdit.json()) as {
      contentHashDrift: boolean;
      currentContentHash: string;
      publishedContentHash: string | null;
    };
    expect(healthAfterJson.contentHashDrift).toBe(true);
    expect(healthAfterJson.publishedContentHash).toBe(check1Json.currentContentHash);
    expect(healthAfterJson.currentContentHash).not.toBe(check1Json.currentContentHash);
    expect(snapshotSpy).toHaveBeenCalledTimes(2);

    // 5. Subsequent /build-check at the new revision hits the updated cache without reloading snapshot
    const checkAfterEdit = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(checkAfterEdit.status).toBe(200);
    expect(((await checkAfterEdit.json()) as { currentContentHash: string }).currentContentHash).toBe(
      healthAfterJson.currentContentHash
    );
    expect(snapshotSpy).toHaveBeenCalledTimes(2);
  });

  it('caches public and private editions independently and invalidates on engine or IR schema version changes', async () => {
    const stateStore = new InMemoryBookPublishingStateStore();
    let headRev = asRevisionId(7);
    const repository = {
      async getHeadRevisionId() {
        return headRev;
      },
    };
    const minimalBundle = {
      schemaVersion: 1,
      generatedAt: '2026-12-13T00:00:00Z',
      site: { title: 'Test', familyName: 'Alder', mode: 'public' },
      people: {},
      events: {},
      places: {},
      sources: {},
      media: {},
      narratives: {},
      kinship: { parentsByPerson: {}, childrenByPerson: {}, spousesByPerson: {} },
    } as unknown as Parameters<
      typeof resolveCachedBookContentHash
    >[0]['loadArchiveBundle'] extends () => Promise<infer B>
      ? B
      : never;
    const loadArchiveBundle = vi.fn(async () => minimalBundle);

    // Cold public -> miss
    const pub1 = await resolveCachedBookContentHash({
      repository,
      stateStore,
      loadArchiveBundle,
      edition: 'public',
      nowIso: '2026-12-13T01:00:00.000Z',
    });
    expect(pub1.cacheHit).toBe(false);
    expect(loadArchiveBundle).toHaveBeenCalledTimes(1);

    // Cold private at same revision -> miss, distinct hash, does not clobber public entry
    const priv1 = await resolveCachedBookContentHash({
      repository,
      stateStore,
      loadArchiveBundle,
      edition: 'private',
      nowIso: '2026-12-13T01:00:01.000Z',
    });
    expect(priv1.cacheHit).toBe(false);
    expect(priv1.currentContentHash).not.toBe(pub1.currentContentHash);
    expect(loadArchiveBundle).toHaveBeenCalledTimes(2);

    // Both public and private now hit cache independently
    const pub2 = await resolveCachedBookContentHash({
      repository,
      stateStore,
      loadArchiveBundle,
      edition: 'public',
      nowIso: '2026-12-13T01:00:02.000Z',
    });
    const priv2 = await resolveCachedBookContentHash({
      repository,
      stateStore,
      loadArchiveBundle,
      edition: 'private',
      nowIso: '2026-12-13T01:00:03.000Z',
    });
    expect(pub2.cacheHit).toBe(true);
    expect(pub2.currentContentHash).toBe(pub1.currentContentHash);
    expect(priv2.cacheHit).toBe(true);
    expect(priv2.currentContentHash).toBe(priv1.currentContentHash);
    expect(loadArchiveBundle).toHaveBeenCalledTimes(2);

    // Changing engineVersion invalidates cache and persists new entry
    const engineBump = await resolveCachedBookContentHash({
      repository,
      stateStore,
      loadArchiveBundle,
      edition: 'public',
      engineVersion: '9.0.0',
      nowIso: '2026-12-13T01:00:04.000Z',
    });
    expect(engineBump.cacheHit).toBe(false);
    expect(engineBump.currentContentHash).not.toBe(pub1.currentContentHash);
    expect(loadArchiveBundle).toHaveBeenCalledTimes(3);

    // Changing irSchemaVersion invalidates cache and persists new entry
    const irBump = await resolveCachedBookContentHash({
      repository,
      stateStore,
      loadArchiveBundle,
      edition: 'public',
      engineVersion: '9.0.0',
      irSchemaVersion: '9.1.0',
      nowIso: '2026-12-13T01:00:05.000Z',
    });
    expect(irBump.cacheHit).toBe(false);
    expect(irBump.currentContentHash).not.toBe(engineBump.currentContentHash);
    expect(loadArchiveBundle).toHaveBeenCalledTimes(4);

    // Incrementing headRevisionId invalidates private cache
    headRev = asRevisionId(8);
    const privAfterRev = await resolveCachedBookContentHash({
      repository,
      stateStore,
      loadArchiveBundle,
      edition: 'private',
      nowIso: '2026-12-13T01:00:06.000Z',
    });
    expect(privAfterRev.cacheHit).toBe(false);
    expect(loadArchiveBundle).toHaveBeenCalledTimes(5);
  });

  it('SqlBookPublishingStateStore persists cached hashes and falls back cleanly when cached_content_hashes_json column is not yet migrated', async () => {
    let row: Record<string, unknown> | null = null;
    let hasHashCacheColumn = false;
    const fallback = new InMemoryBookPublishingStateStore();
    const sqlStore = new SqlBookPublishingStateStore(
      {
        adapterKind: 'd1',
        namespace: 'book_publishing',
        async query(sql, _params, mapper) {
          if (!hasHashCacheColumn && sql.includes('cached_content_hashes_json')) {
            throw new Error('no such column: cached_content_hashes_json');
          }
          return row ? [mapper(row)] : [];
        },
        async run(sql, params) {
          if (!hasHashCacheColumn && sql.includes('cached_content_hashes_json')) {
            throw new Error('no such column: cached_content_hashes_json');
          }
          row = {
            singleton_key: params?.[0],
            published_content_hash: params?.[1],
            published_engine_version: params?.[2],
            synced_plugin_version: params?.[3],
            last_build_status: params?.[4],
            last_build_at: params?.[5],
            manifest_json: params?.[6],
            updated_at: params?.[7],
            ...(hasHashCacheColumn ? { cached_content_hashes_json: params?.[8] } : {}),
          };
          return { changes: 1 };
        },
        async first() {
          return null;
        },
        async batch() {
          return [];
        },
      },
      fallback
    );

    // Before migration 0003: preserves published_content_hash via legacy 8-column SQL and returns empty cache
    await sqlStore.saveState({
      publishedContentHash: 'sha256:published1',
      cachedContentHashes: {
        public: {
          headRevisionId: 3,
          edition: 'public',
          engineVersion: BOOK_TYPST_ENGINE_VERSION,
          irSchemaVersion: BOOK_IR_SCHEMA_VERSION,
          contentHash: 'sha256:cached1',
          computedAt: '2026-12-13T00:00:00.000Z',
        },
      },
      updatedAt: '2026-12-13T00:00:00.000Z',
    });
    const beforeMigration = await sqlStore.getState();
    expect(beforeMigration?.publishedContentHash).toBe('sha256:published1');
    expect(beforeMigration?.cachedContentHashes).toEqual({});

    // After migration 0003: persists and reads cachedContentHashes directly from SQL
    hasHashCacheColumn = true;
    await sqlStore.saveState({
      cachedContentHashes: {
        public: {
          headRevisionId: 3,
          edition: 'public',
          engineVersion: BOOK_TYPST_ENGINE_VERSION,
          irSchemaVersion: BOOK_IR_SCHEMA_VERSION,
          contentHash: 'sha256:cached1',
          computedAt: '2026-12-13T00:01:00.000Z',
        },
      },
      updatedAt: '2026-12-13T00:01:00.000Z',
    });
    const afterMigration = await sqlStore.getState();
    expect(afterMigration?.publishedContentHash).toBe('sha256:published1');
    expect(afterMigration?.cachedContentHashes.public?.contentHash).toBe('sha256:cached1');
    expect(afterMigration?.cachedContentHashes.public?.headRevisionId).toBe(3);

    // Malformed cached_content_hashes_json degrades safely to empty cache
    const mutableRow = row as Record<string, unknown> | null;
    if (mutableRow) {
      mutableRow['cached_content_hashes_json'] = '{not-valid-json';
    }
    const corrupted = await sqlStore.getState();
    expect(corrupted?.cachedContentHashes).toEqual({});
  });

  it('reuses the warm revision-keyed hash cache inside onPluginVersionUpdated without reloading the archive snapshot', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const snapshotSpy = vi.spyOn(ports.repository, 'loadActiveSnapshot');
    const updateAdapter = new InMemorySiteUpdateAdapter({
      currentVersion: '0.142.0',
      supportsLiveApply: true,
      availableRelease: {
        version: '0.143.0',
        tag: 'v0.143.0',
        published_at: '2026-05-01T12:00:00.000Z',
        bump_kind: 'minor',
        summary: 'Updated book publishing engine.',
        highlights: ['Revision-keyed content hash cache'],
        sha256: null,
        provenance_url: null,
        release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.143.0',
        requires_migrations: [],
        breaking_notes: null,
      },
    });
    const backend = createFakeLiveBackend();
    const syncSpy = vi.spyOn(backend, 'syncDeployment');

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        siteUpdatePort: updateAdapter,
        plugins: [
          createBookPublishingServerPlugin({
            bookBackend: backend,
            ciPublishToken: CI_TOKEN,
          }),
        ],
      },
    });

    await ports.repository.upsertUser({
      email: 'admin@example.com',
      role: 'admin',
      display_name: 'Site Admin',
      added_by: 'system',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const adminCookie = await makeSessionCookie('admin@example.com', 'admin', ports.clock);

    // Warm the cache via /build-check
    const checkRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`, {
        headers: { authorization: `Bearer ${CI_TOKEN}` },
      })
    );
    expect(checkRes.status).toBe(200);
    expect(snapshotSpy).toHaveBeenCalledTimes(1);

    // Trigger onPluginVersionUpdated -> should hit warm cache without calling loadActiveSnapshot again
    const applyRes = await server.fetch(
      new Request('https://archive.example/api/admin/updates/apply', {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ target_version: '0.143.0', create_backup: false }),
      })
    );
    expect(applyRes.status).toBe(200);
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(snapshotSpy).toHaveBeenCalledTimes(1);
  });
});
