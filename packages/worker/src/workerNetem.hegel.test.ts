import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { FakeAuthProvider, FixedClock, InMemoryEmailSender, signSessionToken } from '@kinloom/server';
import {
  CONTRACT_SESSION_SECRET,
  CONTRACT_TEST_ORIGIN,
  createSyntheticHistoricalPerson,
  createSyntheticSiteConfig,
} from '@kinloom/server/testing';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyWorkerNetemRequest, WORKER_HEGEL_SETTINGS, workerNetemStepGen } from './hegelNetem.test.js';
import {
  createCloudflareWorker,
  createOpenFinancePlugin,
  createPageVisitStatsPlugin,
  createPronunciationPlugin,
  createRecipesServerPlugin,
  D1ArchiveRepository,
  type D1Database,
  ensureD1SchemaBootstrapped,
  type Fetcher,
  type KinloomWorkerEnv,
  type R2Bucket,
} from './index.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const MIGRATION_FILES = [
  '0001_initial.sql',
  '0002_pronunciations.sql',
  '0003_pronunciation_provenance.sql',
  '0004_plugin_settings.sql',
  '0005_page_visit_stats.sql',
  '0006_plugin_migrations.sql',
  '0007_steward_reviews.sql',
  '0008_user_onboarding.sql',
  '0009_site_updates.sql',
  '0010_site_update_runtime.sql',
] as const;

const MIGRATION_SCRIPTS = MIGRATION_FILES.map((file) =>
  readFileSync(resolve(THIS_DIR, '../migrations', file), 'utf8')
);

async function applySqlScript(db: D1Database, sqlScript: string): Promise<void> {
  const withoutComments = sqlScript
    .split('\n')
    .map((line) => (line.trimStart().startsWith('--') ? '' : line))
    .join('\n');
  const statements = withoutComments
    .split(';')
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.length > 0);
  if (statements.length > 0) {
    await db.batch(statements.map((stmt) => db.prepare(stmt)));
  }
}

async function dropAllUserTables(db: D1Database): Promise<void> {
  const tables = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
    )
    .all<{ name: string }>();
  if (tables.results.length > 0) {
    await db.batch(tables.results.map((row) => db.prepare(`DROP TABLE IF EXISTS "${row.name}"`)));
  }
}

function createFakeAssets(): Fetcher {
  return {
    fetch: async (input) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      );
      if (url.pathname === '/assets/app.js') {
        return new Response('console.log("kinloom");', {
          status: 200,
          headers: { 'content-type': 'application/javascript' },
        });
      }
      if (url.pathname === '/index.html' || url.pathname === '/') {
        return new Response('<!doctype html><html><body>Kinloom</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      return new Response('Not found', { status: 404 });
    },
  };
}

function assertStructuredErrorJson(body: unknown, context: string): void {
  expect(body, `${context}: expected JSON object`).toBeTypeOf('object');
  expect(body, `${context}: expected non-null JSON`).not.toBeNull();
  const envelope = body as { error?: { code?: unknown; message?: unknown } };
  expect(envelope.error, `${context}: expected error envelope`).toBeTypeOf('object');
  expect(typeof envelope.error?.code, `${context}: expected string error.code`).toBe('string');
  expect(typeof envelope.error?.message, `${context}: expected string error.message`).toBe('string');
}

function assertSecurityHeaders(res: Response, context: string): void {
  expect(res.headers.get('x-content-type-options'), `${context}: nosniff`).toBe('nosniff');
  expect(res.headers.get('x-frame-options'), `${context}: frame-options`).toBe('DENY');
  expect(res.headers.get('content-security-policy'), `${context}: csp`).toBeTruthy();
  expect(res.headers.get('referrer-policy'), `${context}: referrer-policy`).toBeTruthy();
  expect(res.headers.get('strict-transport-security'), `${context}: hsts`).toBeTruthy();
}

describe('Worker D1/R2 HTTP API & auto-bootstrap under Hegel + netem fault injection', () => {
  let mf: Miniflare;
  let db: D1Database;
  let bootstrapDb: D1Database;
  let bucket: R2Bucket;
  let env: KinloomWorkerEnv;
  let adminCookie: string;
  let worker: ReturnType<typeof createCloudflareWorker>;
  const clock = new FixedClock(new Date('2026-12-03T12:00:00.000Z'));
  const siteConfig = createSyntheticSiteConfig();

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      compatibilityDate: '2026-08-06',
      script: 'export default { fetch() { return new Response("ok"); } };',
      d1Databases: {
        DB: 'kinloom-worker-netem-db',
        DB_BOOTSTRAP: 'kinloom-worker-netem-bootstrap-db',
      },
      r2Buckets: {
        MEDIA_BUCKET: 'kinloom-worker-netem-bucket',
      },
    });

    db = (await mf.getD1Database('DB')) as unknown as D1Database;
    bootstrapDb = (await mf.getD1Database('DB_BOOTSTRAP')) as unknown as D1Database;
    bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;

    for (const sql of MIGRATION_SCRIPTS) {
      await applySqlScript(db, sql);
    }

    const repo = new D1ArchiveRepository(db, { privacyConfig: siteConfig.privacy, clock });
    await repo.upsertUser({
      email: 'admin@example.test',
      display_name: 'Admin Netem',
      role: 'admin',
      added_by: 'bootstrap',
      added_at: clock.nowIso(),
      last_login_at: clock.nowIso(),
    });

    const adminToken = await signSessionToken({
      secret: CONTRACT_SESSION_SECRET,
      clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'admin@example.test',
        display_name: 'Admin Netem',
        role: 'admin',
      },
    });
    adminCookie = `__Host-kinloom_session=${adminToken}`;

    env = {
      DB: db,
      MEDIA_BUCKET: bucket,
      ASSETS: createFakeAssets(),
      SESSION_SECRET: CONTRACT_SESSION_SECRET,
      BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test',
      SITE_ORIGIN: CONTRACT_TEST_ORIGIN,
    };

    worker = createCloudflareWorker({
      siteConfig,
      clock,
      emailSender: new InMemoryEmailSender(),
      authProvider: new FakeAuthProvider(),
      plugins: [
        createRecipesServerPlugin(),
        createOpenFinancePlugin(),
        createPageVisitStatsPlugin(),
        createPronunciationPlugin(),
      ],
    });

    const seedPerson = createSyntheticHistoricalPerson({ id: 'per_netem_seed', slug: 'netem-seed' });
    const seedRes = await worker.fetch(
      new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: CONTRACT_TEST_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          entity_id: seedPerson.id,
          data: seedPerson,
          has_primary_source: true,
          summary: 'Seed person for worker netem property tests',
        }),
      }),
      env
    );
    expect(seedRes.status).toBe(201);
  }, 20_000);

  afterAll(async () => {
    await mf.dispose();
  });

  it('never returns 500 and always returns structured 4xx JSON on malformed/corrupted/truncated/empty/wrong-content-type payloads across JSON endpoints', async () => {
    const endpointGen = gs.sampledFrom([
      { method: 'POST', path: '/api/auth/magic-link/request', allowsEmptyNoop: false },
      { method: 'PUT', path: '/api/auth/me/onboarding', allowsEmptyNoop: true },
      { method: 'POST', path: '/api/entities/person', allowsEmptyNoop: false },
      { method: 'PUT', path: '/api/entities/person/per_netem_seed', allowsEmptyNoop: false },
      { method: 'DELETE', path: '/api/entities/person/per_netem_seed', allowsEmptyNoop: false },
      { method: 'POST', path: '/api/batches', allowsEmptyNoop: false },
      { method: 'POST', path: '/api/talk/person/per_netem_seed', allowsEmptyNoop: false },
      { method: 'POST', path: '/api/admin/invites', allowsEmptyNoop: false },
      { method: 'POST', path: '/api/admin/agent-tokens', allowsEmptyNoop: false },
      { method: 'PUT', path: '/api/admin/plugin-settings/recipes', allowsEmptyNoop: false },
      { method: 'POST', path: '/api/recipes', allowsEmptyNoop: false },
      { method: 'PUT', path: '/api/admin/open-finance', allowsEmptyNoop: false },
      { method: 'POST', path: '/api/observability/page-visits/beacon', allowsEmptyNoop: false },
      { method: 'POST', path: '/api/pronunciation/generate', allowsEmptyNoop: false },
    ] as const);

    const faultStepGen = workerNetemStepGen([
      'corrupt_body',
      'empty_body',
      'truncated_json',
      'wrong_content_type',
    ]);

    await hegel.testAsync(
      async (tc) => {
        const endpoint = tc.draw(endpointGen);
        const step = tc.draw(faultStepGen);

        const responses = await applyWorkerNetemRequest(
          (req) => worker.fetch(req, env),
          () =>
            new Request(`${CONTRACT_TEST_ORIGIN}${endpoint.path}`, {
              method: endpoint.method,
              headers: {
                cookie: adminCookie,
                origin: CONTRACT_TEST_ORIGIN,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ placeholder: true }),
            }),
          step
        );

        for (const res of responses) {
          const rawText = await res.text();
          const ctx = `${endpoint.method} ${endpoint.path} [${step.kind}] -> ${res.status} body=${rawText.slice(0, 200)}`;
          expect(res.status, `${ctx}: must never return 5xx`).toBeLessThan(500);
          expect(res.headers.get('content-type') ?? '', `${ctx}: must return JSON`).toContain(
            'application/json'
          );
          let parsed: unknown;
          expect(() => {
            parsed = JSON.parse(rawText);
          }, `${ctx}: body must be valid JSON`).not.toThrow();

          if (step.kind === 'empty_body' && endpoint.allowsEmptyNoop) {
            expect(res.status === 200 || (res.status >= 400 && res.status < 500), ctx).toBe(true);
            if (res.status >= 400) {
              assertStructuredErrorJson(parsed, ctx);
            }
          } else {
            expect(res.status, `${ctx}: must return 4xx`).toBeGreaterThanOrEqual(400);
            assertStructuredErrorJson(parsed, ctx);
          }
          assertSecurityHeaders(res, ctx);
        }
      },
      { ...WORKER_HEGEL_SETTINGS, testCases: 20 }
    );
  }, 15_000);

  it('maintains cold auto-bootstrap idempotency and zero corrupt state under concurrent duplicate_replay and delay_reorder', async () => {
    const bootstrapRouteGen = gs.sampledFrom([
      '/api/health',
      '/api/site-config',
      '/api/bundle',
      '/api/auth/me',
    ] as const);
    const concurrencyStepGen = workerNetemStepGen(['duplicate_replay', 'delay_reorder', 'ok']);

    await hegel.testAsync(
      async (tc) => {
        const steps = tc.draw(
          gs.arrays(
            gs.record({
              path: bootstrapRouteGen,
              step: concurrencyStepGen,
            }),
            { minSize: 2, maxSize: 2 }
          )
        );

        await dropAllUserTables(bootstrapDb);

        const coldWorker = createCloudflareWorker({
          siteConfig,
          clock,
          autoBootstrapD1: true,
          emailSender: new InMemoryEmailSender(),
          authProvider: new FakeAuthProvider(),
        });

        const coldEnv: KinloomWorkerEnv = {
          DB: bootstrapDb,
          MEDIA_BUCKET: bucket,
          ASSETS: createFakeAssets(),
          SESSION_SECRET: CONTRACT_SESSION_SECRET,
          ARCHIVE_MODE: 'public',
          SITE_ORIGIN: CONTRACT_TEST_ORIGIN,
        };

        const nestedResponses = await Promise.all(
          steps.map(({ path, step }) =>
            applyWorkerNetemRequest(
              (req) => coldWorker.fetch(req, coldEnv),
              () => new Request(`${CONTRACT_TEST_ORIGIN}${path}`, { method: 'GET' }),
              step
            )
          )
        );

        const allResponses = nestedResponses.flat();
        for (const res of allResponses) {
          const text = await res.text();
          expect(res.status, `cold auto-bootstrap failed with ${res.status}: ${text}`).toBeLessThan(500);
          assertSecurityHeaders(res, 'cold auto-bootstrap');
        }

        // Subsequent ensureD1SchemaBootstrapped must fast-path idempotently
        const followUp = await ensureD1SchemaBootstrapped(bootstrapDb);
        expect(followUp.bootstrapped).toBe(false);
        expect(followUp.statementsExecuted).toBe(0);

        // Verify site_runtime_config persisted cleanly without corruption
        const runtimeRows = await bootstrapDb
          .prepare('SELECT id, site_config_json, worker_options_json FROM site_runtime_config')
          .all<{ id: number; site_config_json: string; worker_options_json: string }>();
        expect(runtimeRows.results.length).toBe(1);
        expect(() => JSON.parse(runtimeRows.results[0]?.site_config_json ?? '')).not.toThrow();
        expect(() => JSON.parse(runtimeRows.results[0]?.worker_options_json ?? '')).not.toThrow();
      },
      {
        ...WORKER_HEGEL_SETTINGS,
        testCases: 20,
        suppressHealthCheck: [hegel.HealthCheck.TooSlow],
      }
    );
  }, 90_000);

  // BUG FOUND BY HEGEL+NETEM:
  // packages/worker/src/adapters/d1/autoBootstrap.ts:50-93 defines drifted column names/constraints
  // compared to packages/worker/migrations/0001_initial.sql:51-103 and D1ArchiveRepository:
  // - `users` defines `created_at` instead of `added_at` -> GET /api/admin/users returns HTTP 500
  // - `invites` omits `uses` and `last_used_at` and makes `expires_at NOT NULL`
  // - `magic_links` defines `consumed_at`/`created_at` instead of `used_at`
  // - `agent_tokens` checks `scope IN ('read','write','admin')` instead of `('write_batch','read_backup')`
  // - `talk_comments` defines `comment_id TEXT`/`body` instead of `INTEGER AUTOINCREMENT`/`body_md`/`edited_at`
  // Shrunk counterexample: draw_1 = { method: "GET", path: "/api/admin/users" }, draw_2 = { kind: "duplicate_replay", delayTicks: 0 }
  it('provisions schema-compatible core D1 tables on cold auto-bootstrap for admin/talk/auth API routes', async () => {
    const endpointGen = gs.sampledFrom([
      { method: 'GET', path: '/api/admin/users' },
      { method: 'GET', path: '/api/admin/invites' },
      { method: 'GET', path: '/api/admin/agent-tokens' },
      { method: 'GET', path: '/api/talk/person/per_boot_1' },
    ] as const);
    const stepGen = workerNetemStepGen(['duplicate_replay', 'delay_reorder']);

    await dropAllUserTables(bootstrapDb);

    const coldWorker = createCloudflareWorker({
      siteConfig,
      clock,
      autoBootstrapD1: true,
      emailSender: new InMemoryEmailSender(),
      authProvider: new FakeAuthProvider(),
    });

    const coldEnv: KinloomWorkerEnv = {
      DB: bootstrapDb,
      MEDIA_BUCKET: bucket,
      ASSETS: createFakeAssets(),
      SESSION_SECRET: CONTRACT_SESSION_SECRET,
      BOOTSTRAP_ADMIN_EMAIL: 'admin@example.test',
      ARCHIVE_MODE: 'public',
      SITE_ORIGIN: CONTRACT_TEST_ORIGIN,
    };

    await hegel.testAsync(
      async (tc) => {
        const endpoint = tc.draw(endpointGen);
        const step = tc.draw(stepGen);

        const responses = await applyWorkerNetemRequest(
          (req) => coldWorker.fetch(req, coldEnv),
          () =>
            new Request(`${CONTRACT_TEST_ORIGIN}${endpoint.path}`, {
              method: endpoint.method,
              headers: {
                cookie: adminCookie,
                origin: CONTRACT_TEST_ORIGIN,
              },
            }),
          step
        );

        for (const res of responses) {
          const text = await res.text();
          expect(
            res.status,
            `auto-bootstrapped ${endpoint.method} ${endpoint.path} [${step.kind}] -> ${res.status} body=${text}`
          ).toBeLessThan(500);
        }
      },
      { ...WORKER_HEGEL_SETTINGS, testCases: 20 }
    );
  }, 15_000);

  it('preserves D1/R2 consistency and optimistic concurrency under duplicate_replay and delay_reorder on entity writes and reads', async () => {
    const stepGen = workerNetemStepGen(['duplicate_replay', 'delay_reorder']);
    let seq = 0;

    await hegel.testAsync(
      async (tc) => {
        const createStep = tc.draw(stepGen);
        const updateStep = tc.draw(stepGen);
        const readStep = tc.draw(stepGen);
        const birthYear = tc.draw(gs.integers({ minValue: 1750, maxValue: 1920 }));

        seq += 1;
        const personId = `per_netem_conc_${seq}`;
        const basePerson = createSyntheticHistoricalPerson({
          id: personId,
          slug: `netem-person-${seq}`,
          full_name: `Netem Person ${seq}`,
          birth_edtf: `${birthYear}-05-10`,
          death_edtf: `${birthYear + 60}-08-20`,
        });

        // 1. Create under duplicate_replay or delay_reorder
        const createResponses = await applyWorkerNetemRequest(
          (req) => worker.fetch(req, env),
          () =>
            new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person`, {
              method: 'POST',
              headers: {
                cookie: adminCookie,
                origin: CONTRACT_TEST_ORIGIN,
                'content-type': 'application/json',
              },
              body: JSON.stringify({
                entity_id: personId,
                data: basePerson,
                has_primary_source: true,
                summary: `Create ${personId}`,
              }),
            }),
          createStep
        );

        const createStatuses = createResponses.map((r) => r.status);
        for (const res of createResponses) {
          const txt = await res.clone().text();
          expect(res.status, `create ${personId} [${createStep.kind}] body=${txt}`).toBeLessThan(500);
        }
        const createdCount = createStatuses.filter((s) => s === 201).length;
        expect(createdCount, `exactly one create must succeed for ${personId}, got ${createStatuses}`).toBe(
          1
        );
        if (createStep.kind === 'duplicate_replay') {
          expect(createStatuses.sort()).toEqual([201, 409]);
        }

        // Read the winning revision id from D1
        const entityRow = await db
          .prepare('SELECT current_revision_id FROM entities WHERE entity_type = ? AND entity_id = ?')
          .bind('person', personId)
          .first<{ current_revision_id: number }>();
        expect(entityRow).not.toBeNull();
        const rev1 = entityRow?.current_revision_id ?? 0;
        expect(rev1).toBeGreaterThan(0);

        // 2. Concurrent update racing on the same expected_parent_revision_id
        const updatedPerson = {
          ...basePerson,
          full_name: `Netem Person ${seq} Updated`,
        };
        const updateResponses = await applyWorkerNetemRequest(
          (req) => worker.fetch(req, env),
          () =>
            new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person/${personId}`, {
              method: 'PUT',
              headers: {
                cookie: adminCookie,
                origin: CONTRACT_TEST_ORIGIN,
                'content-type': 'application/json',
              },
              body: JSON.stringify({
                expected_parent_revision_id: rev1,
                data: updatedPerson,
                has_primary_source: true,
                summary: `Update ${personId}`,
              }),
            }),
          updateStep
        );

        const updateStatuses = updateResponses.map((r) => r.status);
        for (const res of updateResponses) {
          const txt = await res.clone().text();
          expect(res.status, `update ${personId} [${updateStep.kind}] body=${txt}`).toBeLessThan(500);
        }
        expect(updateStatuses.filter((s) => s === 200).length).toBe(1);
        if (updateStep.kind === 'duplicate_replay') {
          expect(updateStatuses.sort()).toEqual([200, 409]);
        }

        // 3. Read revisions under netem delay/replay and verify intact state
        const readResponses = await applyWorkerNetemRequest(
          (req) => worker.fetch(req, env),
          () =>
            new Request(`${CONTRACT_TEST_ORIGIN}/api/revisions?entity_type=person&entity_id=${personId}`, {
              method: 'GET',
              headers: { cookie: adminCookie },
            }),
          readStep
        );

        for (const res of readResponses) {
          expect(res.status).toBe(200);
          const payload = (await res.json()) as { items: Array<{ action: string }> };
          expect(payload.items.length).toBe(2);
        }
      },
      { ...WORKER_HEGEL_SETTINGS, testCases: 20 }
    );
  }, 15_000);

  it('enforces security headers, CSRF/method handling, and zero 500s across arbitrary paths, query strings, and headers', async () => {
    const pathPrefixGen = gs.sampledFrom([
      '/api/health',
      '/api/bundle',
      '/api/revisions',
      '/api/entities/person',
      '/api/auth/me',
      '/api/recipes',
      '/api/pronunciations',
      '/api/unknown-endpoint',
      '/media/',
      '/person/',
      '/invite/',
      '/og/',
      '/',
    ] as const);

    const safeSegmentGen = gs.text({
      minSize: 0,
      maxSize: 24,
      alphabet: 'abcdefghijklmnopqrstuvwxyz0123456789-_%.',
    });

    const queryKeyGen = gs.sampledFrom([
      'q',
      'limit',
      'cursor',
      'entity_type',
      'entity_id',
      'next',
      'since',
      'filter',
      'unknown_param',
    ] as const);

    const methodGen = gs.sampledFrom(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const);
    const originGen = gs.sampledFrom([
      CONTRACT_TEST_ORIGIN,
      'https://evil.example',
      'https://other.test:8443',
      '',
    ] as const);
    const acceptGen = gs.sampledFrom([
      'application/json',
      'text/html',
      '*/*',
      'application/octet-stream',
    ] as const);

    const stepGen = workerNetemStepGen(['ok', 'delay_reorder', 'duplicate_replay', 'empty_body']);

    await hegel.testAsync(
      async (tc) => {
        const prefix = tc.draw(pathPrefixGen);
        const seg1 = tc.draw(safeSegmentGen);
        const seg2 = tc.draw(safeSegmentGen);
        const queryKey = tc.draw(queryKeyGen);
        const queryVal = tc.draw(safeSegmentGen);
        const method = tc.draw(methodGen);
        const origin = tc.draw(originGen);
        const accept = tc.draw(acceptGen);
        const includeCookie = tc.draw(gs.booleans());
        const step = tc.draw(stepGen);

        const rawPath =
          `${prefix}${seg1 ? `/${encodeURIComponent(seg1)}` : ''}${seg2 ? `/${encodeURIComponent(seg2)}` : ''}`.replace(
            /\/{2,}/g,
            '/'
          );
        const url = `${CONTRACT_TEST_ORIGIN}${rawPath}?${queryKey}=${encodeURIComponent(queryVal)}`;

        const headers: Record<string, string> = {
          accept,
          'x-custom-fuzz': seg1 || 'fuzz',
        };
        if (origin) {
          headers['origin'] = origin;
        }
        if (includeCookie) {
          headers['cookie'] = adminCookie;
        }
        const hasBody = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
        if (hasBody) {
          headers['content-type'] = 'application/json';
        }

        const responses = await applyWorkerNetemRequest(
          (req) => worker.fetch(req, env),
          () =>
            new Request(url, {
              method,
              headers,
              ...(hasBody ? { body: '{}' } : {}),
            }),
          step
        );

        for (const res of responses) {
          const ctx = `${method} ${rawPath}?${queryKey}=${queryVal} origin=${origin} cookie=${includeCookie} [${step.kind}] -> ${res.status}`;
          expect(res.status, `${ctx}: must never return 500`).toBeLessThan(500);
          assertSecurityHeaders(res, ctx);

          // Cross-origin foreign requests must never be reflected in Access-Control-Allow-Origin
          if (origin && origin !== CONTRACT_TEST_ORIGIN) {
            expect(res.headers.get('access-control-allow-origin'), `${ctx}: no foreign ACAO`).not.toBe(
              origin
            );
          }

          // Cross-origin mutating API requests with a session cookie must never succeed (CSRF protection)
          if (
            rawPath.startsWith('/api/') &&
            hasBody &&
            includeCookie &&
            origin &&
            origin !== CONTRACT_TEST_ORIGIN
          ) {
            expect(res.status, `${ctx}: cross-origin mutation must be rejected`).toBeGreaterThanOrEqual(400);
          }
        }
      },
      { ...WORKER_HEGEL_SETTINGS, testCases: 20 }
    );
  }, 15_000);
});
