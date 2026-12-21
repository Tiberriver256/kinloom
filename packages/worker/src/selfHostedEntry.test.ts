import { createGitHubActionsBookBackend } from '@kinloom/book-backend-github-actions';
import { type KinloomSiteConfig, parseKinloomConfig } from '@kinloom/core';
import { FixedClock, getSessionCookieName, signSessionToken } from '@kinloom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BOOK_PUBLISHING_PLUGIN_ID,
  BUILTIN_SERVER_PLUGIN_IDS,
  classifyWorkerServerPlugins,
  D1PluginSettingsStore,
  D1SiteUpdateAdapter,
  type ExecutionContext,
  ensureD1SchemaBootstrapped,
  ensureSiteUpdateCheckpointsWorkerVersionColumn,
  type KinloomServerPlugin,
  type KinloomWorkerEnv,
  loadSiteRuntimeConfig,
  MCP_SERVER_PLUGIN_ID,
  PRONUNCIATION_PLUGIN_ID,
  persistSiteRuntimeConfig,
  type R2Bucket,
  RECIPES_PLUGIN_ID,
  WEEKLY_DIGEST_PLUGIN_ID,
} from './index.js';
import {
  buildFallbackSiteConfigFromEnv,
  createSelfHostedCloudflareWorker,
  type SelfHostedBookBackendFactory,
} from './selfHostedEntry.js';
import { createMiniflareWorker } from './testing/createMiniflareWorker.js';
import type { D1Database } from './types.js';

describe('selfHostedEntry, runtimeConfigStore, and legacy D1 checkpoint fallbacks', () => {
  const mf = createMiniflareWorker({
    d1Databases: {
      DB_ENV_CFG: 'self-hosted-env-cfg-db',
      DB_PERSISTED: 'self-hosted-persisted-db',
      DB_FALLBACK: 'self-hosted-fallback-db',
      DB_STORE: 'self-hosted-store-db',
      DB_BOOK_CI: 'self-hosted-book-ci-db',
      DB_BOOK_D1: 'self-hosted-book-d1-db',
    },
    r2Buckets: ['MEDIA_BUCKET'],
  });

  let bucket: R2Bucket;

  beforeAll(async () => {
    bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('derives clean fallback site configs across worker script names, origins, punctuation-only slugs, and malformed URLs', () => {
    const fromPunctuation = buildFallbackSiteConfigFromEnv({
      CLOUDFLARE_WORKER_SCRIPT_NAME: '---',
    });
    expect(fromPunctuation.site.familyName).toBe('Kinloom');
    expect(fromPunctuation.site.title).toBe('Kinloom Family Archive');
    expect(fromPunctuation.site.gedcomSourceName).toBe('KINLOOM_ARCHIVE');
    expect(fromPunctuation.defaultBranchId).toBe('main');

    const fromOrigin = buildFallbackSiteConfigFromEnv({
      SITE_ORIGIN: 'https://alder-archive-worker.workers.dev',
    });
    expect(fromOrigin.site.familyName).toBe('Alder');
    expect(fromOrigin.site.title).toBe('Alder Family Archive');
    expect(fromOrigin.site.gedcomSourceName).toBe('ALDER_ARCHIVE');
    expect(fromOrigin.defaultBranchId).toBe('alder');

    const fromBadOrigin = buildFallbackSiteConfigFromEnv({
      SITE_ORIGIN: ':::not-a-valid-url:::',
    });
    expect(fromBadOrigin.site.familyName).toBe('Family');
    expect(fromBadOrigin.site.title).toBe('Family Archive');

    const fromEmpty = buildFallbackSiteConfigFromEnv({});
    expect(fromEmpty.site.title).toBe('Family Archive');
  });

  it('resolves runtime configuration across KINLOOM_SITE_CONFIG_JSON, D1 site_runtime_config, plugin aliases, and env fallback', async () => {
    const clock = new FixedClock('2026-11-29T04:00:00Z');
    const waitUntilPromises: Array<Promise<unknown>> = [];
    const ctx: ExecutionContext = {
      waitUntil(p) {
        waitUntilPromises.push(p);
      },
      passThroughOnException: vi.fn(),
    };

    // 1) KINLOOM_SITE_CONFIG_JSON takes priority and reuses cached worker instance across identical requests + scheduled()
    const dbEnvCfg = (await mf.getD1Database('DB_ENV_CFG')) as unknown as D1Database;
    await persistSiteRuntimeConfig(
      dbEnvCfg,
      {
        siteConfig: parseKinloomConfig({
          schemaVersion: 1,
          site: { title: 'Older Persisted Title', familyName: 'Older', gedcomSourceName: 'OLDER' },
        }),
        workerOptions: {
          enabledBuiltinPluginIds: ['recipes', 'unknown-plugin-alias'],
        },
        updatedAt: '2026-11-29T01:00:00Z',
      },
      { createTableIfMissing: true }
    );

    const selfHosted = createSelfHostedCloudflareWorker({
      clock,
      siteUpdateFetch: async () => new Response('not found', { status: 404 }),
    });

    const envWithJson: KinloomWorkerEnv = {
      DB: dbEnvCfg,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'self-hosted-test-session-secret-32chars',
      ARCHIVE_MODE: 'public',
      CF_WEB_ANALYTICS_TOKEN: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
      KINLOOM_SITE_CONFIG_JSON: JSON.stringify({
        schemaVersion: 1,
        site: {
          title: 'Env Binding Override Archive',
          familyName: 'EnvOverride',
          gedcomSourceName: 'ENV_OVERRIDE',
        },
      }),
    };

    const firstRes = await selfHosted.fetch(
      new Request('https://override.archive.example/api/site-config'),
      envWithJson,
      ctx
    );
    expect(firstRes.status).toBe(200);
    const firstJson = (await firstRes.json()) as {
      siteConfig: KinloomSiteConfig;
      mode: string;
      enabledServerPlugins: string[];
    };
    expect(firstJson.siteConfig.site.title).toBe('Env Binding Override Archive');
    expect(firstJson.mode).toBe('public');
    expect(firstJson.enabledServerPlugins).toEqual([
      RECIPES_PLUGIN_ID,
      MCP_SERVER_PLUGIN_ID,
      WEEKLY_DIGEST_PLUGIN_ID,
    ]);

    // Second request hits cached worker fingerprint + HEAD /api/health returns empty 200
    const headHealth = await selfHosted.fetch(
      new Request('https://override.archive.example/api/health', { method: 'HEAD' }),
      envWithJson,
      ctx
    );
    expect(headHealth.status).toBe(200);
    expect(await headHealth.text()).toBe('');

    await selfHosted.scheduled?.(
      { cron: '0 4 * * *', scheduledTime: Date.parse('2026-11-29T04:00:00Z'), noRetry: vi.fn() },
      envWithJson,
      ctx
    );

    // 2) Malformed KINLOOM_SITE_CONFIG_JSON falls back cleanly to persisted D1 site_runtime_config + siteConfig.plugins aliases
    const dbPersisted = (await mf.getD1Database('DB_PERSISTED')) as unknown as D1Database;
    await persistSiteRuntimeConfig(
      dbPersisted,
      {
        siteConfig: parseKinloomConfig({
          schemaVersion: 1,
          site: {
            title: 'Persisted D1 Family Archive',
            familyName: 'Persisted',
            gedcomSourceName: 'PERSISTED_D1',
          },
          brand: { siteName: 'Persisted Crest', surface: 'parchment' },
          wiki: { allowTalk: false },
          plugins: ['book-publishing', 'pronunciations', 'unrecognized-plugin'],
        }),
        workerOptions: {
          archiveMode: 'private',
          compatibilityDate: '2026-08-06',
        },
        updatedAt: '2026-11-29T02:00:00Z',
      },
      { createTableIfMissing: true }
    );

    const persistedRes = await selfHosted.fetch(
      new Request('https://persisted.archive.example/api/site-config'),
      {
        DB: dbPersisted,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'self-hosted-test-session-secret-32chars',
        KINLOOM_SITE_CONFIG_JSON: '{malformed-json',
      }
    );
    expect(persistedRes.status).toBe(200);
    const persistedJson = (await persistedRes.json()) as {
      siteConfig: KinloomSiteConfig;
      mode: string;
      authenticated: boolean;
      enabledServerPlugins: string[];
    };
    expect(persistedJson.siteConfig.site.title).toBe('Persisted D1 Family Archive');
    expect(persistedJson.siteConfig.brand?.siteName).toBe('Persisted Crest');
    expect(persistedJson.siteConfig.wiki?.allowTalk).toBe(false);
    expect(persistedJson.mode).toBe('private');
    expect(persistedJson.authenticated).toBe(false);
    expect(persistedJson.enabledServerPlugins).toEqual([
      BOOK_PUBLISHING_PLUGIN_ID,
      PRONUNCIATION_PLUGIN_ID,
      MCP_SERVER_PLUGIN_ID,
      WEEKLY_DIGEST_PLUGIN_ID,
    ]);

    // When siteConfig.plugins contains only unknown names, falls back to all BUILTIN_SERVER_PLUGIN_IDS
    await persistSiteRuntimeConfig(dbPersisted, {
      siteConfig: parseKinloomConfig({
        schemaVersion: 1,
        site: {
          title: 'Unknown Plugins Fallback Archive',
          familyName: 'Fallback',
          gedcomSourceName: 'FALLBACK_D1',
        },
        plugins: ['non-existent-plugin'],
      }),
      updatedAt: '2026-11-29T03:00:00Z',
    });
    const unknownPluginRes = await selfHosted.fetch(
      new Request('https://persisted.archive.example/api/site-config'),
      {
        DB: dbPersisted,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'self-hosted-test-session-secret-32chars',
        ARCHIVE_MODE: 'public',
      }
    );
    const unknownPluginJson = (await unknownPluginRes.json()) as { enabledServerPlugins: string[] };
    expect(unknownPluginJson.enabledServerPlugins).toEqual([...BUILTIN_SERVER_PLUGIN_IDS]);

    // 3) Unmigrated empty D1 with no KINLOOM_SITE_CONFIG_JSON boots using env fallback
    const dbFallback = (await mf.getD1Database('DB_FALLBACK')) as unknown as D1Database;
    const fallbackRes = await selfHosted.fetch(
      new Request('https://mercer.archive.example/api/site-config'),
      {
        DB: dbFallback,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'self-hosted-test-session-secret-32chars',
        CLOUDFLARE_WORKER_SCRIPT_NAME: 'mercer-archive',
        ARCHIVE_MODE: 'public',
      }
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackJson = (await fallbackRes.json()) as {
      siteConfig: KinloomSiteConfig;
      enabledServerPlugins: string[];
    };
    expect(fallbackJson.siteConfig.site.title).toBe('Mercer Family Archive');
    expect(fallbackJson.enabledServerPlugins).toEqual([...BUILTIN_SERVER_PLUGIN_IDS]);
  });

  it('prefers explicit KINLOOM_SITE_CONFIG_JSON plugins over stale D1 persistedPluginIds and mounts kinloom-mcp-server on legacy site_runtime_config upgrades', async () => {
    const clock = new FixedClock('2026-12-04T04:00:00Z');
    const selfHosted = createSelfHostedCloudflareWorker({
      clock,
      siteUpdateFetch: async () => new Response('not found', { status: 404 }),
    });
    const dbUpgrade = (await mf.getD1Database('DB_ENV_CFG')) as unknown as D1Database;

    // Seed an older site_runtime_config predating kinloom-mcp-server
    await persistSiteRuntimeConfig(
      dbUpgrade,
      {
        siteConfig: parseKinloomConfig({
          schemaVersion: 1,
          site: { title: 'Legacy Upgraded Archive', familyName: 'Legacy', gedcomSourceName: 'LEGACY' },
        }),
        workerOptions: {
          archiveMode: 'public',
          enabledBuiltinPluginIds: [BOOK_PUBLISHING_PLUGIN_ID, RECIPES_PLUGIN_ID],
        },
        updatedAt: '2026-10-01T00:00:00Z',
      },
      { createTableIfMissing: true }
    );

    // 1) Booting from older site_runtime_config (no KINLOOM_SITE_CONFIG_JSON) mounts kinloom-mcp-server
    const upgradedRes = await selfHosted.fetch(
      new Request('https://legacy.archive.example/api/site-config'),
      {
        DB: dbUpgrade,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'self-hosted-test-session-secret-32chars',
      }
    );
    expect(upgradedRes.status).toBe(200);
    const upgradedJson = (await upgradedRes.json()) as { enabledServerPlugins: string[] };
    expect(upgradedJson.enabledServerPlugins).toEqual([
      BOOK_PUBLISHING_PLUGIN_ID,
      RECIPES_PLUGIN_ID,
      MCP_SERVER_PLUGIN_ID,
      WEEKLY_DIGEST_PLUGIN_ID,
    ]);

    // 2) Explicit KINLOOM_SITE_CONFIG_JSON.plugins is NOT overridden by stale D1 persistedPluginIds
    const explicitEnvRes = await selfHosted.fetch(
      new Request('https://legacy.archive.example/api/site-config'),
      {
        DB: dbUpgrade,
        MEDIA_BUCKET: bucket,
        SESSION_SECRET: 'self-hosted-test-session-secret-32chars',
        ARCHIVE_MODE: 'public',
        KINLOOM_SITE_CONFIG_JSON: JSON.stringify({
          schemaVersion: 1,
          site: { title: 'Explicit Plugins Archive', familyName: 'Explicit', gedcomSourceName: 'EXPLICIT' },
          plugins: ['pronunciation'],
        }),
      }
    );
    expect(explicitEnvRes.status).toBe(200);
    const explicitEnvJson = (await explicitEnvRes.json()) as { enabledServerPlugins: string[] };
    expect(explicitEnvJson.enabledServerPlugins).toEqual([
      PRONUNCIATION_PLUGIN_ID,
      MCP_SERVER_PLUGIN_ID,
      WEEKLY_DIGEST_PLUGIN_ID,
    ]);
  });

  it('persists, parses, and heals runtimeConfigStore edge cases cleanly', async () => {
    const dbStore = (await mf.getD1Database('DB_STORE')) as unknown as D1Database;

    // Missing table returns null on load and false on persist without createTableIfMissing
    expect(await loadSiteRuntimeConfig(dbStore)).toBeNull();
    expect(
      await persistSiteRuntimeConfig(dbStore, {
        siteConfig: buildFallbackSiteConfigFromEnv({}),
        updatedAt: '2026-11-29T00:00:00Z',
      })
    ).toBe(false);

    // Round-trip full workerOptions including custom plugins & compatibilityDate
    expect(
      await persistSiteRuntimeConfig(
        dbStore,
        {
          siteConfig: buildFallbackSiteConfigFromEnv({ CLOUDFLARE_WORKER_SCRIPT_NAME: 'alden' }),
          workerOptions: {
            archiveMode: 'public',
            enabledBuiltinPluginIds: [RECIPES_PLUGIN_ID],
            hasCustomServerPlugins: true,
            customServerPluginIds: ['custom-plugin-x'],
            compatibilityDate: '2026-08-06',
          },
          updatedAt: '2026-11-29T04:00:00Z',
        },
        { createTableIfMissing: true }
      )
    ).toBe(true);

    const loadedFull = await loadSiteRuntimeConfig(dbStore);
    expect(loadedFull?.siteConfig.site.familyName).toBe('Alden');
    expect(loadedFull?.workerOptions).toEqual({
      archiveMode: 'public',
      enabledBuiltinPluginIds: [RECIPES_PLUGIN_ID],
      hasCustomServerPlugins: true,
      customServerPluginIds: ['custom-plugin-x'],
      compatibilityDate: '2026-08-06',
    });

    // compatibilityDate: null round-trips cleanly
    if (!loadedFull) {
      throw new Error('Expected loadedFull');
    }
    await persistSiteRuntimeConfig(dbStore, {
      siteConfig: loadedFull.siteConfig,
      workerOptions: { compatibilityDate: null },
      updatedAt: '2026-11-29T04:05:00Z',
    });
    expect((await loadSiteRuntimeConfig(dbStore))?.workerOptions.compatibilityDate).toBeNull();

    // Non-object JSON array and malformed JSON in worker_options_json degrade safely to {}
    await dbStore.prepare("UPDATE site_runtime_config SET worker_options_json = '[]' WHERE id = 1").run();
    expect((await loadSiteRuntimeConfig(dbStore))?.workerOptions).toEqual({});

    await dbStore
      .prepare("UPDATE site_runtime_config SET worker_options_json = '{bad-json' WHERE id = 1")
      .run();
    expect((await loadSiteRuntimeConfig(dbStore))?.workerOptions).toEqual({});

    // Blank or invalid site_config_json returns null
    await dbStore.prepare("UPDATE site_runtime_config SET site_config_json = '   ' WHERE id = 1").run();
    expect(await loadSiteRuntimeConfig(dbStore)).toBeNull();

    await dbStore.prepare("UPDATE site_runtime_config SET site_config_json = '{bad' WHERE id = 1").run();
    expect(await loadSiteRuntimeConfig(dbStore)).toBeNull();

    // Non-string worker_options_json / updated_at from stub DB
    const nonStringMetaStub = {
      prepare() {
        return {
          async first() {
            return {
              site_config_json: JSON.stringify(buildFallbackSiteConfigFromEnv({})),
              worker_options_json: null,
              updated_at: null,
            };
          },
        };
      },
    } as unknown as D1Database;
    const loadedStub = await loadSiteRuntimeConfig(nonStringMetaStub);
    expect(loadedStub?.workerOptions).toEqual({});
    expect(loadedStub?.updatedAt).toBe('');

    // ensureSiteUpdateCheckpointsWorkerVersionColumn edge cases:
    // 1) Duplicate column race succeeds and caches WeakSet entry
    const dupRaceStub = {
      prepare(sql: string) {
        return {
          async all() {
            if (sql.includes('PRAGMA')) {
              return { results: [{ name: 'checkpoint_id' }] };
            }
            return { results: [] };
          },
          async run() {
            throw new Error('D1_ERROR: duplicate column name: worker_version_id');
          },
        };
      },
    } as unknown as D1Database;
    expect(await ensureSiteUpdateCheckpointsWorkerVersionColumn(dupRaceStub)).toBe(true);
    // Second call hits verifiedCheckpointColumnDbs WeakSet fast-path
    expect(await ensureSiteUpdateCheckpointsWorkerVersionColumn(dupRaceStub)).toBe(true);

    // 2) Non-duplicate ALTER error returns false
    const fatalAlterStub = {
      prepare(sql: string) {
        return {
          async all() {
            if (sql.includes('PRAGMA')) {
              return { results: [{ name: 'checkpoint_id' }] };
            }
            return { results: [] };
          },
          async run() {
            throw 'disk full';
          },
        };
      },
    } as unknown as D1Database;
    expect(await ensureSiteUpdateCheckpointsWorkerVersionColumn(fatalAlterStub)).toBe(false);

    // 3) PRAGMA throwing returns false; non-array results returns false
    const throwingPragmaStub = {
      prepare() {
        throw new Error('D1 unavailable');
      },
    } as unknown as D1Database;
    expect(await ensureSiteUpdateCheckpointsWorkerVersionColumn(throwingPragmaStub)).toBe(false);

    const nonArrayPragmaStub = {
      prepare() {
        return {
          async all() {
            return { results: null };
          },
        };
      },
    } as unknown as D1Database;
    expect(await ensureSiteUpdateCheckpointsWorkerVersionColumn(nonArrayPragmaStub)).toBe(false);

    // classifyWorkerServerPlugins ignores whitespace-only plugin IDs
    const blankPlugin = { id: '   ', name: 'Blank', version: '1.0.0' } as KinloomServerPlugin;
    expect(classifyWorkerServerPlugins([blankPlugin])).toEqual({
      enabledBuiltinPluginIds: [],
      customServerPluginIds: [],
    });
  });

  it('falls back to 11-column checkpoint queries on missing-column errors and rethrows unexpected D1 failures', async () => {
    const clock = new FixedClock('2026-11-29T04:15:00Z');
    let used11ColInsert = false;
    let used11ColSelect = false;

    const missingColumnStubDb = {
      prepare(sql: string) {
        const execFirst = async () => {
          if (sql.includes('MAX(revision_id)')) {
            return { head_rev: 5 };
          }
          if (sql.includes('COUNT(*)')) {
            return { cnt: 3 };
          }
          return null;
        };
        const execAll = async () => {
          if (sql.includes('PRAGMA table_info')) {
            return { results: [] };
          }
          if (sql.includes('FROM entities')) {
            return { results: [] };
          }
          if (sql.includes('FROM kinship_edges')) {
            return { results: [] };
          }
          if (sql.includes('SELECT checkpoint_id') && sql.includes('worker_version_id')) {
            throw new Error('D1_ERROR: no such column: worker_version_id');
          }
          if (sql.includes('SELECT checkpoint_id')) {
            used11ColSelect = true;
            return {
              results: [
                {
                  checkpoint_id: 'chk_11col',
                  created_at: '2026-11-29T04:15:00Z',
                  created_by: 'admin@archive.example',
                  from_version: '0.97.0',
                  target_version: '0.99.0',
                  head_revision_id: 5,
                  entity_count: 3,
                  schema_migration_level: '0009_site_updates.sql',
                  backup_ref: 'r2://backups/updates/chk_11col.json',
                  d1_bookmark: 'd1-rev-5',
                  note: null,
                },
              ],
            };
          }
          return { results: [] };
        };
        const execRun = async () => {
          if (sql.includes('INSERT INTO site_update_checkpoints') && sql.includes('worker_version_id')) {
            throw new Error('D1_ERROR: table site_update_checkpoints has no column named worker_version_id');
          }
          if (sql.includes('INSERT INTO site_update_checkpoints')) {
            used11ColInsert = true;
          }
          return { success: true, meta: { duration: 0, changes: 1, last_row_id: 0 } };
        };
        return {
          first: execFirst,
          all: execAll,
          run: execRun,
          bind() {
            return { first: execFirst, all: execAll, run: execRun };
          },
        };
      },
    } as unknown as D1Database;

    const fallbackAdapter = new D1SiteUpdateAdapter({
      db: missingColumnStubDb,
      bucket,
      clock,
      currentVersion: '0.97.0',
    });

    const cp = await fallbackAdapter.createCheckpoint({
      fromVersion: '0.97.0',
      targetVersion: '0.99.0',
      createdBy: 'admin@archive.example',
    });
    expect(used11ColInsert).toBe(true);
    expect(cp.head_revision_id).toBe(5);

    const listed = await fallbackAdapter.listCheckpoints();
    expect(used11ColSelect).toBe(true);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.worker_version_id).toBeNull();

    // Non-missing-column DB failure rethrows on both createCheckpoint and listCheckpoints
    const ioErrorStubDb = {
      prepare(sql: string) {
        const fail = async () => {
          throw new Error('D1_ERROR: disk I/O error');
        };
        const okFirst = async () => ({ head_rev: 1, cnt: 1 });
        const okAll = async () => {
          if (sql.includes('SELECT checkpoint_id')) {
            throw new Error('D1_ERROR: disk I/O error');
          }
          return { results: [] };
        };
        return {
          first: okFirst,
          all: okAll,
          run: fail,
          bind() {
            return { first: okFirst, all: okAll, run: fail };
          },
        };
      },
    } as unknown as D1Database;

    const ioAdapter = new D1SiteUpdateAdapter({
      db: ioErrorStubDb,
      bucket,
      clock,
      currentVersion: '0.99.0',
    });
    await expect(
      ioAdapter.createCheckpoint({
        fromVersion: '0.99.0',
        targetVersion: '0.99.1',
        createdBy: 'admin@archive.example',
      })
    ).rejects.toThrow('disk I/O error');
    await expect(ioAdapter.listCheckpoints()).rejects.toThrow('disk I/O error');
  });

  it('wires BOOK_CI_PUBLISH_TOKEN and GitHub Actions book backend env vars cleanly with static fallback and cache invalidation', async () => {
    const clock = new FixedClock('2026-12-11T12:00:00Z');
    const sessionSecret = 'self-hosted-book-ci-session-secret-32c';
    const ciToken = 'synthetic-book-ci-token-0123456789';
    const dbBookCi = (await mf.getD1Database('DB_BOOK_CI')) as unknown as D1Database;
    await ensureD1SchemaBootstrapped(dbBookCi);

    const adminEmail = 'steward@example.org';
    await dbBookCi
      .prepare(
        'INSERT INTO users (email, display_name, role, added_by, added_at, last_login_at) VALUES (?, ?, ?, ?, ?, NULL)'
      )
      .bind(adminEmail, 'Alder Steward', 'admin', 'bootstrap', clock.nowIso())
      .run();

    const adminToken = await signSessionToken({
      secret: sessionSecret,
      clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: adminEmail,
        display_name: 'Alder Steward',
        role: 'admin',
      },
    });
    const adminCookie = `${getSessionCookieName(true)}=${adminToken}`;

    const githubBookBackendFactory: SelfHostedBookBackendFactory = ({ github, fetchImpl }) =>
      github.owner && github.repo
        ? createGitHubActionsBookBackend({
            owner: github.owner,
            repo: github.repo,
            branch: github.branch,
            ...(github.workflowPath ? { workflowPath: github.workflowPath } : {}),
            githubToken: github.githubToken,
            ciPublishTokenConfigured: github.ciPublishTokenConfigured,
            fetchImpl,
          })
        : null;

    const selfHosted = createSelfHostedCloudflareWorker({
      clock,
      siteUpdateFetch: async () => new Response('not found', { status: 404 }),
      bookBackendFactory: githubBookBackendFactory,
    });

    const selfHostedWithoutBookBackend = createSelfHostedCloudflareWorker({
      clock,
      siteUpdateFetch: async () => new Response('not found', { status: 404 }),
    });

    const baseEnv: KinloomWorkerEnv = {
      DB: dbBookCi,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: sessionSecret,
      ARCHIVE_MODE: 'private',
      CLOUDFLARE_WORKER_SCRIPT_NAME: 'alder-archive',
      BOOK_CI_PUBLISH_TOKEN: `  ${ciToken}  `,
    };

    const unauthCheck = await selfHosted.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/build-check'),
      baseEnv
    );
    expect(unauthCheck.status).toBe(401);

    const wrongTokenCheck = await selfHosted.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/build-check', {
        headers: { authorization: 'Bearer wrong-token-value' },
      }),
      baseEnv
    );
    expect(wrongTokenCheck.status).toBe(401);

    const wrongTokenBundle = await selfHosted.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/bundle', {
        headers: { authorization: 'Bearer wrong-token-value' },
      }),
      baseEnv
    );
    expect(wrongTokenBundle.status).toBe(401);

    const staticCheckRes = await selfHosted.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/build-check', {
        headers: { authorization: `Bearer ${ciToken}` },
      }),
      baseEnv
    );
    expect(staticCheckRes.status).toBe(200);
    const staticCheckJson = (await staticCheckRes.json()) as {
      backendId: string;
      backendKind: string;
      needsRebuild: boolean;
    };
    expect(staticCheckJson.backendKind).toBe('static');
    expect(staticCheckJson.needsRebuild).toBe(true);

    const bundleRes = await selfHosted.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/bundle', {
        headers: { authorization: `Bearer ${ciToken}` },
      }),
      baseEnv
    );
    expect(bundleRes.status).toBe(200);
    const bundleJson = (await bundleRes.json()) as {
      bundle: { people: unknown[] };
      siteConfig: KinloomSiteConfig;
    };
    expect(Array.isArray(bundleJson.bundle.people)).toBe(true);
    expect(bundleJson.siteConfig.site.familyName).toBe('Alder');

    // Adding BOOK_GITHUB_OWNER + BOOK_GITHUB_REPO invalidates the cached Worker fingerprint and selects github-actions.
    const ghEnv: KinloomWorkerEnv = {
      ...baseEnv,
      BOOK_GITHUB_OWNER: 'octo-org',
      BOOK_GITHUB_REPO: 'alder-archive',
      BOOK_GITHUB_BRANCH: 'release',
      BOOK_GITHUB_WORKFLOW_FILE: 'alder-book-publish.yml',
    };

    const ghCheckRes = await selfHosted.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/build-check', {
        headers: { authorization: `Bearer ${ciToken}` },
      }),
      ghEnv
    );
    expect(ghCheckRes.status).toBe(200);
    const ghCheckJson = (await ghCheckRes.json()) as {
      backendId: string;
      backendKind: string;
    };
    expect(ghCheckJson.backendId).toBe('kinloom-book-backend-github-actions');
    expect(ghCheckJson.backendKind).toBe('github-actions');

    const scheduleRes = await selfHosted.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/backend/schedule', {
        headers: { cookie: adminCookie },
      }),
      ghEnv
    );
    expect(scheduleRes.status).toBe(200);
    const scheduleJson = (await scheduleRes.json()) as {
      backendKind: string;
      schedule: { source: string };
    };
    expect(scheduleJson.backendKind).toBe('github-actions');
    expect(scheduleJson.schedule.source).toBe('.github/workflows/alder-book-publish.yml');

    const setupRes = await selfHosted.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/backend/setup', {
        headers: { cookie: adminCookie },
      }),
      ghEnv
    );
    expect(setupRes.status).toBe(200);
    const setupJson = (await setupRes.json()) as {
      backendKind: string;
      checks: Array<{ id: string; status: string; detail: string }>;
    };
    expect(setupJson.backendKind).toBe('github-actions');
    expect(setupJson.checks.find((c) => c.id === 'repo')?.detail).toBe(
      'octo-org/alder-archive (branch: release)'
    );
    expect(setupJson.checks.find((c) => c.id === 'ci-publish-token')?.status).toBe('pass');

    // Full workflow path and BOOK_GITHUB_TOKEN also invalidate the fingerprint cleanly.
    const fullPathEnv: KinloomWorkerEnv = {
      ...ghEnv,
      BOOK_GITHUB_TOKEN: 'ghp_synthetic_token_0123456789',
      BOOK_GITHUB_WORKFLOW_FILE: '.github/workflows/custom-books.yml',
    };
    const fullPathCheckRes = await selfHosted.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/build-check', {
        headers: { authorization: `Bearer ${ciToken}` },
      }),
      fullPathEnv
    );
    expect(fullPathCheckRes.status).toBe(200);
    const fullPathCheckJson = (await fullPathCheckRes.json()) as { backendKind: string };
    expect(fullPathCheckJson.backendKind).toBe('github-actions');

    const decoupledCheckRes = await selfHostedWithoutBookBackend.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/build-check', {
        headers: { authorization: `Bearer ${ciToken}` },
      }),
      ghEnv
    );
    expect(decoupledCheckRes.status).toBe(200);
    const decoupledCheckJson = (await decoupledCheckRes.json()) as { backendKind: string };
    expect(decoupledCheckJson.backendKind).toBe('static');
  });

  it('wires GitHub Actions book backend from D1 plugin_settings and secrets when BOOK_* env vars are absent', async () => {
    const clock = new FixedClock('2026-12-11T12:30:00Z');
    const d1CiToken = 'd1-stored-book-ci-token-987654';
    const dbBookD1 = (await mf.getD1Database('DB_BOOK_D1')) as unknown as D1Database;
    await ensureD1SchemaBootstrapped(dbBookD1);

    const settingsStore = new D1PluginSettingsStore(dbBookD1);
    await settingsStore.savePluginSettings({
      pluginId: BOOK_PUBLISHING_PLUGIN_ID,
      values: {
        github_owner: 'alder-org',
        github_repo: 'alder-family-books',
        github_branch: 'main',
      },
      secretMutations: [
        { key: 'book_ci_publish_token', action: 'set', value: d1CiToken },
        { key: 'github_token', action: 'set', value: 'ghp_d1_stored_synthetic_token' },
      ],
      updatedBy: 'steward@example.org',
      updatedAt: clock.nowIso(),
    });

    const selfHosted = createSelfHostedCloudflareWorker({
      clock,
      siteUpdateFetch: async () => new Response('not found', { status: 404 }),
      bookBackendFactory: ({ github, fetchImpl }) =>
        github.owner && github.repo
          ? createGitHubActionsBookBackend({
              owner: github.owner,
              repo: github.repo,
              branch: github.branch,
              ...(github.workflowPath ? { workflowPath: github.workflowPath } : {}),
              githubToken: github.githubToken,
              ciPublishTokenConfigured: github.ciPublishTokenConfigured,
              fetchImpl,
            })
          : null,
    });

    const envWithoutBookVars: KinloomWorkerEnv = {
      DB: dbBookD1,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'self-hosted-book-d1-session-secret-32c',
      ARCHIVE_MODE: 'private',
      CLOUDFLARE_WORKER_SCRIPT_NAME: 'alder-archive',
    };

    const rejected = await selfHosted.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/build-check'),
      envWithoutBookVars
    );
    expect(rejected.status).toBe(401);

    const checkRes = await selfHosted.fetch(
      new Request('https://alder.example.com/api/plugins/book-publishing/build-check', {
        headers: { authorization: `Bearer ${d1CiToken}` },
      }),
      envWithoutBookVars
    );
    expect(checkRes.status).toBe(200);
    const checkJson = (await checkRes.json()) as {
      backendId: string;
      backendKind: string;
    };
    expect(checkJson.backendId).toBe('kinloom-book-backend-github-actions');
    expect(checkJson.backendKind).toBe('github-actions');
  });

  it('reports magicLink capability accurately, delivers magic links via Resend when RESEND_API_KEY is set, and invalidates worker cache on email secret changes', async () => {
    const db = (await mf.getD1Database('DB_FALLBACK')) as unknown as D1Database;
    await ensureD1SchemaBootstrapped(db);

    const clock = new FixedClock('2026-12-02T12:00:00Z');
    const selfHosted = createSelfHostedCloudflareWorker({
      clock,
      siteUpdateFetch: async () => new Response('not found', { status: 404 }),
    });

    const baseEnv: KinloomWorkerEnv = {
      DB: db,
      MEDIA_BUCKET: bucket,
      SESSION_SECRET: 'self-hosted-resend-session-secret-32c',
      ARCHIVE_MODE: 'private',
      BOOTSTRAP_ADMIN_EMAIL: 'steward@example.org',
      CLOUDFLARE_WORKER_SCRIPT_NAME: 'alder-archive',
    };

    // 1. Neither RESEND_API_KEY nor SEND_EMAIL -> authProviders.magicLink: false
    const unconfiguredMeRes = await selfHosted.fetch(
      new Request('https://alder.example.com/api/auth/me'),
      baseEnv
    );
    expect(unconfiguredMeRes.status).toBe(200);
    const unconfiguredMe = (await unconfiguredMeRes.json()) as {
      authProviders: { google: boolean; magicLink: boolean };
    };
    expect(unconfiguredMe.authProviders).toEqual({ google: false, magicLink: false });

    // 2. Adding RESEND_API_KEY + EMAIL_FROM invalidates cache -> magicLink: true and POST /api/auth/magic-link delivers via Resend
    const resendCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      resendCalls.push({ url, init });
      return new Response(JSON.stringify({ id: 're_magic_001' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    try {
      const resendEnv: KinloomWorkerEnv = {
        ...baseEnv,
        RESEND_API_KEY: 're_worker_free_key_123456',
        EMAIL_FROM: 'noreply@archive.example',
      };

      const configuredMeRes = await selfHosted.fetch(
        new Request('https://alder.example.com/api/auth/me'),
        resendEnv
      );
      expect(configuredMeRes.status).toBe(200);
      const configuredMe = (await configuredMeRes.json()) as {
        authProviders: { google: boolean; magicLink: boolean };
      };
      expect(configuredMe.authProviders).toEqual({ google: false, magicLink: true });

      const magicLinkRes = await selfHosted.fetch(
        new Request('https://alder.example.com/api/auth/magic-link/request', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'https://alder.example.com',
          },
          body: JSON.stringify({ email: 'steward@example.org' }),
        }),
        resendEnv
      );
      expect(magicLinkRes.status).toBe(202);
      expect(resendCalls).toHaveLength(1);
      expect(resendCalls[0]!.url).toBe('https://api.resend.com/emails');
      const sentBody = JSON.parse(String(resendCalls[0]!.init?.body)) as {
        from: string;
        to: string[];
      };
      expect(sentBody.from).toContain('noreply@archive.example');
      expect(sentBody.to).toEqual(['steward@example.org']);

      // 3. Updating EMAIL_FROM takes effect immediately on the next request
      const updatedFromRes = await selfHosted.fetch(
        new Request('https://alder.example.com/api/auth/magic-link/request', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'https://alder.example.com',
          },
          body: JSON.stringify({ email: 'steward@example.org' }),
        }),
        { ...resendEnv, EMAIL_FROM: 'family@archive.example' }
      );
      expect(updatedFromRes.status).toBe(202);
      expect(resendCalls).toHaveLength(2);
      const updatedBody = JSON.parse(String(resendCalls[1]!.init?.body)) as { from: string };
      expect(updatedBody.from).toContain('family@archive.example');
    } finally {
      fetchSpy.mockRestore();
    }

    // 4. Removing RESEND_API_KEY and adding SEND_EMAIL binding keeps magicLink: true
    const sendEmailMeRes = await selfHosted.fetch(new Request('https://alder.example.com/api/auth/me'), {
      ...baseEnv,
      SEND_EMAIL: {
        send: async () => ({ messageId: 'cf-1' }),
      },
    });
    expect(sendEmailMeRes.status).toBe(200);
    const sendEmailMe = (await sendEmailMeRes.json()) as {
      authProviders: { google: boolean; magicLink: boolean };
    };
    expect(sendEmailMe.authProviders).toEqual({ google: false, magicLink: true });
  });
});
