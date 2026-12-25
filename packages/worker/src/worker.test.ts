import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type ArchiveBundle,
  asBatchId,
  asRevisionId,
  type RawPerson,
  type RevisionRecord,
} from '@kinloom/core';
import {
  FakeAuthProvider,
  FixedClock,
  InMemoryEmailSender,
  MEDIA_CONTENT_SECURITY_POLICY,
  PDF_MEDIA_CONTENT_SECURITY_POLICY,
  readStreamToBytes,
  signSessionToken,
} from '@kinloom/server';
import {
  CONTRACT_SESSION_SECRET,
  CONTRACT_TEST_ORIGIN,
  createSyntheticHistoricalPerson,
  createSyntheticLivingPerson,
  createSyntheticSiteConfig,
  runBackendAdapterContractTests,
} from '@kinloom/server/testing';
import type { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  buildMagicLinkEmailMessage,
  buildMagicLinkMimeMessage,
  CloudflareEmailSender,
  createCloudflareAssetHandler,
  createCloudflareWorker,
  createD1ArchiveRepository,
  type D1Database,
  D1PronunciationLexiconStore,
  DEFAULT_COMPILED_BUNDLE_KEY,
  type Fetcher,
  type KinloomWorkerEnv,
  type R2Bucket,
  R2IncrementalPatchBundleCache,
  R2MediaStore,
  type SendEmailBinding,
  type SendEmailMessageBuilder,
} from './index.js';
import { createMiniflareWorker } from './testing/createMiniflareWorker.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const INITIAL_MIGRATION_SQL = readFileSync(resolve(THIS_DIR, '../migrations/0001_initial.sql'), 'utf8');
const PRONUNCIATIONS_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../migrations/0002_pronunciations.sql'),
  'utf8'
);
const PRONUNCIATIONS_PROVENANCE_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../migrations/0003_pronunciation_provenance.sql'),
  'utf8'
);
const STEWARD_REVIEWS_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../migrations/0007_steward_reviews.sql'),
  'utf8'
);
const REVISIONS_TYPE_REV_INDEX_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../migrations/0014_revisions_type_rev_index.sql'),
  'utf8'
);

interface MiniflareFixture {
  mf: Miniflare;
  db: D1Database;
  bucket: R2Bucket;
  dispose: () => Promise<void>;
}

async function applySqlScript(db: D1Database, sqlScript: string): Promise<void> {
  // Strip single-line SQL comments before splitting statements so Miniflare D1 executes every DDL statement cleanly.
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

const RESET_D1_TABLES = [
  'DELETE FROM steward_reviews',
  'DELETE FROM talk_comments',
  'DELETE FROM watchlists',
  'DELETE FROM agent_tokens',
  'DELETE FROM magic_links',
  'DELETE FROM invites',
  'DELETE FROM users',
  'DELETE FROM kinship_edges',
  'DELETE FROM revisions',
  'DELETE FROM entities',
  'DELETE FROM pronunciation_lexicon',
  'DELETE FROM sqlite_sequence',
] as const;

let sharedWorkerMf: Miniflare | null = null;
let sharedWorkerDb: D1Database | null = null;
let sharedWorkerBucket: R2Bucket | null = null;

async function ensureSharedWorkerMiniflare(): Promise<{
  mf: Miniflare;
  db: D1Database;
  bucket: R2Bucket;
}> {
  if (!sharedWorkerMf || !sharedWorkerDb || !sharedWorkerBucket) {
    sharedWorkerMf = createMiniflareWorker({
      compatibilityDate: '2026-08-06',
      script: `
        export default {
          async fetch(request, env) {
            const url = new URL(request.url);
            if (request.method === 'POST' && url.pathname === '/send') {
              const builder = await request.json();
              const result = await env.SEND_EMAIL.send(builder);
              return Response.json(result);
            }
            return new Response('ok');
          }
        };
      `,
      d1Databases: {
        DB: 'kinloom-test-db',
        PRON_UNMIGRATED_DB: 'kinloom-pron-test-db',
      },
      r2Buckets: { MEDIA_BUCKET: 'kinloom-test-bucket' },
      sendEmailBindings: ['SEND_EMAIL'],
    });
    sharedWorkerDb = (await sharedWorkerMf.getD1Database('DB')) as unknown as D1Database;
    sharedWorkerBucket = (await sharedWorkerMf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
    await applySqlScript(sharedWorkerDb, INITIAL_MIGRATION_SQL);
    await applySqlScript(sharedWorkerDb, PRONUNCIATIONS_MIGRATION_SQL);
    await applySqlScript(sharedWorkerDb, STEWARD_REVIEWS_MIGRATION_SQL);
    await applySqlScript(sharedWorkerDb, REVISIONS_TYPE_REV_INDEX_MIGRATION_SQL);
  }
  return { mf: sharedWorkerMf, db: sharedWorkerDb, bucket: sharedWorkerBucket };
}

interface ListableR2Bucket extends R2Bucket {
  list(options?: { cursor?: string }): Promise<{
    objects: Array<{ key: string }>;
    truncated: boolean;
    cursor?: string;
  }>;
}

async function clearR2Bucket(bucket: R2Bucket): Promise<void> {
  const listable = bucket as ListableR2Bucket;
  let cursor: string | undefined;
  do {
    const listed = await listable.list(cursor ? { cursor } : undefined);
    if (listed.objects.length > 0) {
      await bucket.delete(listed.objects.map((obj: { key: string }) => obj.key));
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

afterAll(async () => {
  if (sharedWorkerMf) {
    await sharedWorkerMf.dispose();
    sharedWorkerMf = null;
    sharedWorkerDb = null;
    sharedWorkerBucket = null;
  }
});

async function createMiniflareFixture(): Promise<MiniflareFixture> {
  const { mf, db, bucket } = await ensureSharedWorkerMiniflare();
  await db.batch(RESET_D1_TABLES.map((sql) => db.prepare(sql)));
  await clearR2Bucket(bucket);

  // Give each test its own R2Bucket handle identity so per-isolate WeakMap bundle memos
  // do not leak across tests after wiping D1 and R2.
  const isolatedBucket: R2Bucket = {
    head: (key) => bucket.head(key),
    get: (key, options) => bucket.get(key, options),
    put: (key, value, options) => bucket.put(key, value, options),
    delete: (keys) => bucket.delete(keys),
    ...(bucket.createMultipartUpload
      ? { createMultipartUpload: (key, options) => bucket.createMultipartUpload!(key, options) }
      : {}),
    ...(bucket.resumeMultipartUpload
      ? { resumeMultipartUpload: (key, uploadId) => bucket.resumeMultipartUpload!(key, uploadId) }
      : {}),
  };

  return {
    mf,
    db,
    bucket: isolatedBucket,
    dispose: async () => {},
  };
}

function extractSetCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const combined = response.headers.get('set-cookie');
  return combined ? [combined] : [];
}

function cookiePairFromSetCookie(setCookie: string): string {
  return setCookie.split(';')[0]?.trim() ?? '';
}

// =============================================================================
// 1. Exact shared Backend Adapter Contract Suite against real Miniflare D1 + R2
// =============================================================================
runBackendAdapterContractTests('Cloudflare D1 + R2 (Miniflare)', async (siteConfig) => {
  const fixture = await createMiniflareFixture();
  const clock = new FixedClock('2026-06-15T12:00:00.000Z');
  const emailSender = new InMemoryEmailSender();
  const authProvider = new FakeAuthProvider();

  return {
    siteConfig,
    ports: {
      repository: createD1ArchiveRepository(fixture.db, { privacyConfig: siteConfig.privacy }),
      bundleCache: new R2IncrementalPatchBundleCache({
        bucket: fixture.bucket,
        siteConfig,
        clock,
        mode: 'private',
      }),
      mediaStore: new R2MediaStore(fixture.bucket),
      emailSender,
      authProvider,
      clock,
    },
    dispose: fixture.dispose,
  };
});

// =============================================================================
// 2. SQLite EXPLAIN QUERY PLAN verification (zero full-table scans on hot queries)
// =============================================================================
describe('D1 migration 0001_initial.sql EXPLAIN QUERY PLAN checks', () => {
  it('uses every required secondary index with zero full-table scans on hot queries', async () => {
    const fixture = await createMiniflareFixture();
    try {
      const explain = async (sql: string, bindings: unknown[] = []): Promise<string[]> => {
        const res = await fixture.db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .bind(...bindings)
          .all<{ detail: string }>();
        return res.results.map((row) => row.detail);
      };

      const queries: Array<{
        name: string;
        sql: string;
        bindings: unknown[];
        expectedIndex: string;
        forbiddenScans: string[];
        forbidTempSort?: boolean;
      }> = [
        {
          name: 'active entity lookup by slug',
          sql: `SELECT entity_id, data_json FROM entities WHERE entity_type = ? AND slug = ? AND deleted_at IS NULL`,
          bindings: ['person', 'arthur-alder'],
          expectedIndex: 'idx_entities_active_slug',
          forbiddenScans: ['SCAN entities'],
        },
        {
          name: 'active snapshot entity load',
          sql: `SELECT entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at FROM entities WHERE deleted_at IS NULL ORDER BY entity_type, entity_id`,
          bindings: [],
          expectedIndex: 'idx_entities_active_type',
          forbiddenScans: ['SCAN entities '],
          forbidTempSort: true,
        },
        {
          name: 'living person lookup',
          sql: `SELECT entity_id, data_json FROM entities WHERE entity_type = 'person' AND deleted_at IS NULL`,
          bindings: [],
          expectedIndex: 'idx_entities_active_type',
          forbiddenScans: ['SCAN entities'],
        },
        {
          name: 'per-record revision history newest-first',
          sql: `SELECT revision_id, summary FROM revisions WHERE entity_type = ? AND entity_id = ? ORDER BY revision_id DESC LIMIT 50`,
          bindings: ['person', 'per_arthur_alder'],
          expectedIndex: 'idx_revisions_entity_history',
          forbiddenScans: ['SCAN revisions'],
          forbidTempSort: true,
        },
        {
          name: 'batch revision lookup',
          sql: `SELECT revision_id, entity_id FROM revisions WHERE batch_id = ? AND batch_id IS NOT NULL ORDER BY revision_id ASC`,
          bindings: ['batch_001'],
          expectedIndex: 'idx_revisions_batch_lookup',
          forbiddenScans: ['SCAN revisions'],
          forbidTempSort: true,
        },
        {
          name: 'recent changes filtered by author_type',
          sql: `SELECT revision_id, author_name FROM revisions WHERE author_type = ? ORDER BY revision_id DESC LIMIT 50`,
          bindings: ['agent'],
          expectedIndex: 'idx_revisions_author_type_recent',
          forbiddenScans: ['SCAN revisions'],
          forbidTempSort: true,
        },
        {
          name: 'active kinship edge lookup',
          sql: `SELECT edge_id FROM kinship_edges WHERE from_person_id = ? AND to_person_id = ? AND relation = ? AND deleted_at IS NULL`,
          bindings: ['per_1', 'per_2', 'parent'],
          expectedIndex: 'idx_kinship_active_edge',
          forbiddenScans: ['SCAN kinship_edges'],
        },
        {
          name: 'kinship reverse lookup by to_person_id',
          sql: `SELECT edge_id FROM kinship_edges WHERE to_person_id = ? AND deleted_at IS NULL`,
          bindings: ['per_2'],
          expectedIndex: 'idx_kinship_to_person',
          forbiddenScans: ['SCAN kinship_edges'],
        },
        {
          name: 'active agent token hash lookup',
          sql: `SELECT token_id, scope FROM agent_tokens WHERE token_hash = ? AND revoked_at IS NULL`,
          bindings: ['0'.repeat(64)],
          expectedIndex: 'idx_agent_tokens_hash',
          forbiddenScans: ['SCAN agent_tokens'],
        },
        {
          name: 'entity talk thread chronological lookup',
          sql: `SELECT comment_id, body_md FROM talk_comments WHERE entity_type = ? AND entity_id = ? AND deleted_at IS NULL ORDER BY comment_id ASC`,
          bindings: ['person', 'per_arthur_alder'],
          expectedIndex: 'idx_talk_comments_entity',
          forbiddenScans: ['SCAN talk_comments'],
          forbidTempSort: true,
        },
        {
          name: 'batch entity lookup by entity_type and entity_id via json_each join',
          sql: `SELECT e.entity_type, e.entity_id, e.slug, e.data_json, e.current_revision_id, e.has_primary_source, e.deleted_at, e.updated_at FROM json_each(?) AS k JOIN entities AS e ON e.entity_type = json_extract(k.value, '$[0]') AND e.entity_id = json_extract(k.value, '$[1]')`,
          bindings: ['[["person","per_1"],["event","evt_2"]]'],
          expectedIndex: 'sqlite_autoindex_entities_1',
          forbiddenScans: ['SCAN entities', 'SCAN e'],
        },
        {
          name: 'batch kinship lookup by edge_id IN',
          sql: `SELECT edge_id, from_person_id, to_person_id, relation, family_xref, current_revision_id, deleted_at, updated_at FROM kinship_edges WHERE edge_id IN (SELECT value FROM json_each(?))`,
          bindings: ['["edge_1","edge_2"]'],
          expectedIndex: 'sqlite_autoindex_kinship_edges_1',
          forbiddenScans: ['SCAN kinship_edges'],
        },
        {
          name: 'create-run current revision lookup by entity_type and entity_id',
          sql: `SELECT MAX(r.revision_id) FROM revisions r WHERE r.entity_type = ? AND r.entity_id = ?`,
          bindings: ['person', 'per_1'],
          expectedIndex: 'idx_revisions_entity_history',
          forbiddenScans: ['SCAN revisions', 'SCAN r'],
        },
        {
          name: 'magic-link lookup by email ordered by expires_at DESC',
          sql: `SELECT token_hash, expires_at FROM magic_links WHERE email = ? ORDER BY expires_at DESC`,
          bindings: ['editor@example.test'],
          expectedIndex: 'idx_magic_links_email_expires',
          forbiddenScans: ['SCAN magic_links'],
          forbidTempSort: true,
        },
        {
          name: 'magic-link rate-limit count by email and expires_at window',
          sql: `SELECT COUNT(*) AS count FROM magic_links WHERE email = ? AND expires_at > ?`,
          bindings: ['editor@example.test', '2026-07-01T08:15:00.000Z'],
          expectedIndex: 'idx_magic_links_email_expires',
          forbiddenScans: ['SCAN magic_links'],
          forbidTempSort: true,
        },
        {
          name: 'incremental living-person delta lookup via MATERIALIZED CTE',
          sql: `WITH delta_revs AS MATERIALIZED (
            SELECT entity_id
              FROM revisions
             WHERE entity_type = 'person' AND revision_id > ?
          )
          SELECT r.entity_id AS entity_id,
                 e.entity_id AS active_entity_id,
                 e.deleted_at AS deleted_at,
                 json_extract(e.data_json, '$.is_living') AS is_living,
                 json_extract(e.data_json, '$.birth_edtf') AS birth_edtf,
                 json_extract(e.data_json, '$.death_edtf') AS death_edtf
            FROM (
              SELECT DISTINCT entity_id
                FROM delta_revs
            ) AS r
            LEFT JOIN entities AS e
              ON e.entity_type = 'person' AND e.entity_id = r.entity_id`,
          bindings: [100],
          expectedIndex: 'idx_revisions_type_rev_entity',
          forbiddenScans: ['SCAN revisions', 'idx_revisions_entity_history', 'SCAN entities', 'SCAN e'],
        },
        {
          name: 'getEntityBySlug UNION ALL lookup by slug and entity_id',
          sql: `SELECT entity_type, entity_id, slug, data_json, current_revision_id,
                       has_primary_source, deleted_at, updated_at
                  FROM entities
                 WHERE entity_type = ? AND slug = ? AND deleted_at IS NULL
                UNION ALL
                SELECT entity_type, entity_id, slug, data_json, current_revision_id,
                       has_primary_source, deleted_at, updated_at
                  FROM entities
                 WHERE entity_type = ? AND entity_id = ? AND deleted_at IS NULL
                 LIMIT 1`,
          bindings: ['person', 'arthur-alder', 'person', 'arthur-alder'],
          expectedIndex: 'idx_entities_active_slug',
          forbiddenScans: ['SCAN entities', 'idx_entities_active_type'],
        },
      ];

      for (const check of queries) {
        const plan = await explain(check.sql, check.bindings);
        const joined = plan.join(' | ');
        expect(joined, `Expected index ${check.expectedIndex} for ${check.name}: ${joined}`).toContain(
          check.expectedIndex
        );
        for (const forbidden of check.forbiddenScans) {
          if (forbidden.endsWith(' ')) {
            // Ensure no full-table scan without USING INDEX
            const hasFullScan = plan.some(
              (line) =>
                line.startsWith(forbidden.trim()) &&
                !line.includes('USING INDEX') &&
                !line.includes('USING COVERING INDEX')
            );
            expect(hasFullScan, `Unexpected full table scan for ${check.name}: ${joined}`).toBe(false);
          } else {
            expect(joined, `Unexpected full table scan for ${check.name}: ${joined}`).not.toContain(
              forbidden
            );
          }
        }
        if (check.forbidTempSort) {
          expect(joined, `Unexpected USE TEMP B-TREE for ${check.name}: ${joined}`).not.toContain(
            'USE TEMP B-TREE'
          );
        }
      }

      // Verify getEntityBySlug UNION ALL uses both idx_entities_active_slug and sqlite_autoindex_entities_1
      const slugUnionPlan = (
        await explain(
          `SELECT entity_type, entity_id, slug, data_json, current_revision_id,
                  has_primary_source, deleted_at, updated_at
             FROM entities
            WHERE entity_type = ? AND slug = ? AND deleted_at IS NULL
           UNION ALL
           SELECT entity_type, entity_id, slug, data_json, current_revision_id,
                  has_primary_source, deleted_at, updated_at
             FROM entities
            WHERE entity_type = ? AND entity_id = ? AND deleted_at IS NULL
            LIMIT 1`,
          ['person', 'arthur-alder', 'person', 'arthur-alder']
        )
      ).join(' | ');
      expect(slugUnionPlan).toContain('idx_entities_active_slug');
      expect(slugUnionPlan).toContain('sqlite_autoindex_entities_1');
      expect(slugUnionPlan).not.toContain('idx_entities_active_type');

      // Verify LIVING_DELTA_SQL joins entities by primary key sqlite_autoindex_entities_1
      const livingDeltaPlan = (
        await explain(
          `WITH delta_revs AS MATERIALIZED (
             SELECT entity_id
               FROM revisions
              WHERE entity_type = 'person' AND revision_id > ?
           )
           SELECT r.entity_id AS entity_id,
                  e.entity_id AS active_entity_id,
                  e.deleted_at AS deleted_at,
                  json_extract(e.data_json, '$.is_living') AS is_living,
                  json_extract(e.data_json, '$.birth_edtf') AS birth_edtf,
                  json_extract(e.data_json, '$.death_edtf') AS death_edtf
             FROM (
               SELECT DISTINCT entity_id
                 FROM delta_revs
             ) AS r
             LEFT JOIN entities AS e
               ON e.entity_type = 'person' AND e.entity_id = r.entity_id`,
          [100]
        )
      ).join(' | ');
      expect(livingDeltaPlan).toContain('idx_revisions_type_rev_entity');
      expect(livingDeltaPlan).toContain('sqlite_autoindex_entities_1');
      expect(livingDeltaPlan).not.toContain('idx_revisions_entity_history');
    } finally {
      await fixture.dispose();
    }
  });

  it('prefers active slug over entity_id in getEntityBySlug and skips soft-deleted rows', async () => {
    const fixture = await createMiniflareFixture();
    try {
      const repo = createD1ArchiveRepository(fixture.db);
      const now = '2026-07-01T10:00:00.000Z';
      const personJson = (id: string, name: string) =>
        JSON.stringify({
          id,
          given_name: name,
          surname: 'Example',
          sex: 'U',
          is_living: false,
          birth_edtf: '1880',
          death_edtf: '1950',
        });

      await fixture.db.batch([
        fixture.db
          .prepare(
            `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
             VALUES ('person', 'per_slug_owner', 'per_shared_key', ?, 1, 1, NULL, ?)`
          )
          .bind(personJson('per_slug_owner', 'Slug Owner'), now),
        fixture.db
          .prepare(
            `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
             VALUES ('person', 'per_shared_key', 'other-slug', ?, 2, 1, NULL, ?)`
          )
          .bind(personJson('per_shared_key', 'Id Owner'), now),
        fixture.db
          .prepare(
            `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
             VALUES ('person', 'per_deleted', 'deleted-slug', ?, 3, 1, ?, ?)`
          )
          .bind(personJson('per_deleted', 'Deleted Person'), now, now),
      ]);

      // Active slug match takes precedence over entity_id match
      const collisionMatch = await repo.getEntityBySlug?.('person', 'per_shared_key');
      expect(collisionMatch?.entity_id).toBe('per_slug_owner');

      // Direct entity_id fallback works when no slug matches
      const idFallback = await repo.getEntityBySlug?.('person', 'per_slug_owner');
      expect(idFallback?.entity_id).toBe('per_slug_owner');

      // Soft-deleted rows are excluded whether looked up by slug or entity_id
      expect(await repo.getEntityBySlug?.('person', 'deleted-slug')).toBeNull();
      expect(await repo.getEntityBySlug?.('person', 'per_deleted')).toBeNull();
    } finally {
      await fixture.dispose();
    }
  });
});

// =============================================================================
// 3. Full Cloudflare Worker HTTP lifecycle against real Miniflare D1 + R2
// =============================================================================
describe('createCloudflareWorker full HTTP lifecycle (Miniflare)', () => {
  it('runs bootstrap admin magic link, incremental R2 patching, 409 rollback, single & batch revert, 206 Range video streaming, invite enrollment, scoped tokens, living 422, and 304 caching', async () => {
    const fixture = await createMiniflareFixture();
    try {
      const siteConfig = createSyntheticSiteConfig();
      const clock = new FixedClock('2026-07-01T09:00:00.000Z');
      const sentEmails: SendEmailMessageBuilder[] = [];

      const sendEmailBinding: SendEmailBinding = {
        async send(message: SendEmailMessageBuilder): Promise<{ messageId: string }> {
          sentEmails.push(message);
          return { messageId: '<test-msg@familyloom.org>' };
        },
      };

      const fakeAssets: Fetcher = {
        async fetch(input: Request | string | URL): Promise<Response> {
          const url = new URL(
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
          );
          if (url.pathname === '/index.html') {
            return new Response('<!doctype html><html><body>Kinloom SPA</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            });
          }
          if (url.pathname === '/assets/app.js') {
            return new Response('console.log("kinloom");', {
              status: 200,
              headers: { 'content-type': 'application/javascript; charset=utf-8' },
            });
          }
          // Simulate Cloudflare Assets SPA fallback returning HTML for unknown paths
          return new Response('<!doctype html><html><body>SPA Fallback</body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          });
        },
      };

      const env: KinloomWorkerEnv = {
        DB: fixture.db,
        MEDIA_BUCKET: fixture.bucket,
        ASSETS: fakeAssets,
        SEND_EMAIL: sendEmailBinding,
        SESSION_SECRET: CONTRACT_SESSION_SECRET,
        BOOTSTRAP_ADMIN_EMAIL: 'founder@example.test',
        EMAIL_FROM: 'noreply@familyloom.org',
        ARCHIVE_MODE: 'private',
      };

      const worker = createCloudflareWorker({ siteConfig, clock });

      // 1. Bootstrap admin via magic-link over SEND_EMAIL EmailMessageBuilder binding
      const magicReqRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/magic-link/request`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
          },
          body: JSON.stringify({ email: 'founder@example.test' }),
        }),
        env
      );
      expect(magicReqRes.status).toBe(202);
      expect(sentEmails).toHaveLength(1);
      expect(sentEmails[0]!.from).toEqual({
        email: 'noreply@familyloom.org',
        name: siteConfig.site.title,
      });
      expect(sentEmails[0]!.to).toBe('founder@example.test');
      expect(sentEmails[0]!.subject).toBe(`Sign in to ${siteConfig.site.title}`);
      expect(sentEmails[0]!.text).toBeTypeOf('string');
      expect(sentEmails[0]!.html).toBeTypeOf('string');

      const magicUrlMatch = /https:\/\/archive\.example\.test\/api\/auth\/magic-link\/verify\?[^\s]+/.exec(
        sentEmails[0]!.text ?? ''
      );
      expect(magicUrlMatch).not.toBeNull();
      expect(sentEmails[0]!.html).toContain(magicUrlMatch![0]);

      const interstitialRes = await worker.fetch(new Request(magicUrlMatch![0]), env);
      expect(interstitialRes.status).toBe(200);
      expect(await interstitialRes.text()).toContain('method="POST" action="/api/auth/magic-link/verify"');

      const magicToken = new URL(magicUrlMatch![0]).searchParams.get('token') ?? '';
      const verifyRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/magic-link/verify`, {
          method: 'POST',
          headers: {
            origin: CONTRACT_TEST_ORIGIN,
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ token: magicToken }).toString(),
        }),
        env
      );
      expect(verifyRes.status).toBe(303);
      const adminCookie = cookiePairFromSetCookie(extractSetCookies(verifyRes)[0] ?? '');
      expect(adminCookie).toContain('__Host-kinloom_session=');

      const meRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/me`, { headers: { cookie: adminCookie } }),
        env
      );
      const meBody = (await meRes.json()) as {
        session: { email: string; role: string };
        capabilities: { canManageSite: boolean };
        authProviders: { google: boolean; magicLink: boolean };
      };
      expect(meBody.session.email).toBe('founder@example.test');
      expect(meBody.session.role).toBe('admin');
      expect(meBody.capabilities.canManageSite).toBe(true);
      expect(meBody.authProviders).toEqual({ google: false, magicLink: true });

      // 2. Create and edit person -> verify R2 compiled/archive.json customMetadata + ETag 304
      const arthur = createSyntheticHistoricalPerson();
      const createRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({
            entity_id: arthur.id,
            data: arthur,
            summary: 'Create Arthur Alder record',
            has_primary_source: true,
          }),
        }),
        env
      );
      expect(createRes.status).toBe(201);

      const editRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person/${arthur.id}`, {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({
            expected_parent_revision_id: 1,
            data: { ...arthur, full_name: 'Arthur W. Alder' },
            summary: 'Add middle initial W from census',
            has_primary_source: true,
          }),
        }),
        env
      );
      expect(editRes.status).toBe(200);

      const r2BundleHead = await fixture.bucket.head(DEFAULT_COMPILED_BUNDLE_KEY);
      expect(r2BundleHead?.customMetadata?.['revision']).toBe('2');
      expect(r2BundleHead?.customMetadata?.['etag']).toMatch(/^"r2-[a-f0-9]{8}"$/);

      const bundleRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/bundle`, { headers: { cookie: adminCookie } }),
        env
      );
      expect(bundleRes.status).toBe(200);
      const bundleEtag = bundleRes.headers.get('etag') ?? '';
      expect(bundleEtag).toMatch(/^"r2-[a-f0-9]{8}"$/);
      const bundle = (await bundleRes.json()) as ArchiveBundle;
      expect(bundle.meta.max_revision_id).toBe(2);
      expect(bundle.people.find((p) => p.id === arthur.id)?.full_name).toBe('Arthur W. Alder');

      const notModRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/bundle`, {
          headers: { cookie: adminCookie, 'if-none-match': bundleEtag },
        }),
        env
      );
      expect(notModRes.status).toBe(304);

      // 3. Stale expected_parent_revision_id returns HTTP 409 Conflict with diff and zero partial writes
      const conflictRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person/${arthur.id}`, {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({
            expected_parent_revision_id: 1,
            data: { ...arthur, full_name: 'Arthur Stale Alder' },
            summary: 'Stale edit should conflict',
            has_primary_source: true,
          }),
        }),
        env
      );
      expect(conflictRes.status).toBe(409);
      const conflictBody = (await conflictRes.json()) as {
        error: {
          code: string;
          details: { server_revision_id: number; diff: { hasChanges: boolean } };
        };
      };
      expect(conflictBody.error.code).toBe('OPTIMISTIC_CONFLICT');
      expect(conflictBody.error.details.server_revision_id).toBe(2);
      expect(conflictBody.error.details.diff.hasChanges).toBe(true);

      // 4. Single revision revert (revert rev 2 -> restores 'Arthur Alder' as rev 3)
      const singleRevertRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/revisions/2/revert`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({ summary: 'Undo middle initial edit' }),
        }),
        env
      );
      expect(singleRevertRes.status).toBe(201);
      const revertedEntityRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person/${arthur.id}`, {
          headers: { cookie: adminCookie },
        }),
        env
      );
      const revertedEntity = (await revertedEntityRes.json()) as {
        entity: RawPerson;
        current_revision_id: number;
      };
      expect(revertedEntity.entity.full_name).toBe('Arthur Alder');
      expect(revertedEntity.current_revision_id).toBe(3);

      // 5. Batch submit + batch revert
      const martha = createSyntheticHistoricalPerson({
        id: 'per_martha_alder',
        slug: 'martha-alder',
        full_name: 'Martha Alder',
        given_name: 'Martha',
      });
      const batchRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({
            batch_id: 'batch_worker_01',
            summary: 'addition: Add Martha and refine name',
            has_primary_source: true,
            patches: [
              { action: 'create', entity_type: 'person', entity_id: martha.id, data: martha },
              {
                action: 'update',
                entity_type: 'person',
                entity_id: martha.id,
                data: { full_name: 'Martha Jane Alder' },
                merge: true,
              },
            ],
          }),
        }),
        env
      );
      expect(batchRes.status).toBe(201);

      const batchRevertRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches/batch_worker_01/revert`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({ summary: 'Revert Martha batch' }),
        }),
        env
      );
      expect(batchRevertRes.status).toBe(201);
      const batchRevertBody = (await batchRevertRes.json()) as {
        revisions: RevisionRecord[];
        head_revision_id: number;
      };
      expect(batchRevertBody.revisions.map((r) => r.reverted_revision_id)).toEqual([5, 4]);
      expect(batchRevertBody.head_revision_id).toBe(7);

      // 6. HTTP 206 Partial Content byte-range video streaming from R2
      const videoPayload = new TextEncoder().encode('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
      const uploadForm = new FormData();
      uploadForm.append('file', new File([videoPayload], 'oral-history.mp4', { type: 'video/mp4' }));
      uploadForm.append(
        'metadata',
        JSON.stringify({
          id: 'med_video_r2',
          kind: 'video_story',
          person_ids: [arthur.id],
          caption: 'Arthur oral history recording',
          duration_seconds: 95,
        })
      );
      uploadForm.append('summary', 'addition: Upload oral history clip to R2');

      const uploadRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/media/upload`, {
          method: 'POST',
          headers: { origin: CONTRACT_TEST_ORIGIN, cookie: adminCookie },
          body: uploadForm,
        }),
        env
      );
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as { url: string };

      const rangeRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}${uploaded.url}`, {
          headers: { cookie: adminCookie, range: 'bytes=10-19' },
        }),
        env
      );
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get('accept-ranges')).toBe('bytes');
      expect(rangeRes.headers.get('content-range')).toBe(`bytes 10-19/${videoPayload.byteLength}`);
      expect(rangeRes.headers.get('content-length')).toBe('10');
      expect(await rangeRes.text()).toBe('ABCDEFGHIJ');

      // 7. Living-person portrait upload returns 422 LIVING_MEDIA_FORBIDDEN
      const living = createSyntheticLivingPerson();
      const createLivingRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({
            entity_id: living.id,
            data: living,
            summary: 'Add living Clara Alder',
            has_primary_source: false,
          }),
        }),
        env
      );
      expect(createLivingRes.status).toBe(201);

      const livingPortraitForm = new FormData();
      livingPortraitForm.append(
        'file',
        new File(
          [
            new Uint8Array([
              0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
              0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
            ]),
          ],
          'clara.jpg',
          { type: 'image/jpeg' }
        )
      );
      livingPortraitForm.append(
        'metadata',
        JSON.stringify({ kind: 'portrait', person_ids: [living.id], caption: 'Living portrait' })
      );
      livingPortraitForm.append('summary', 'addition: Attempt living portrait');

      const livingUploadRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/media/upload`, {
          method: 'POST',
          headers: { origin: CONTRACT_TEST_ORIGIN, cookie: adminCookie },
          body: livingPortraitForm,
        }),
        env
      );
      expect(livingUploadRes.status).toBe(422);
      const livingErr = (await livingUploadRes.json()) as { error: { code: string } };
      expect(livingErr.error.code).toBe('LIVING_MEDIA_FORBIDDEN');

      // 8. Invite-to-editor auto-enrollment via magic link (strictly editor, never admin)
      const inviteRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/admin/invites`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({ label: 'Family picnic link', expires_in_days: 14 }),
        }),
        env
      );
      expect(inviteRes.status).toBe(201);
      const { invite_url: inviteUrl } = (await inviteRes.json()) as { invite_url: string };

      const redeemRes = await worker.fetch(new Request(inviteUrl), env);
      expect(redeemRes.status).toBe(302);
      const viewerCookie = cookiePairFromSetCookie(extractSetCookies(redeemRes)[0] ?? '');

      const cousinMagicReq = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/magic-link/request`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: viewerCookie,
          },
          body: JSON.stringify({ email: 'cousin.alex@example.test' }),
        }),
        env
      );
      expect(cousinMagicReq.status).toBe(202);
      const cousinEmail = sentEmails[sentEmails.length - 1]!;
      const cousinVerifyUrl = /https:\/\/archive\.example\.test\/api\/auth\/magic-link\/verify\?[^\s]+/.exec(
        cousinEmail.text ?? ''
      );
      const cousinToken = new URL(cousinVerifyUrl![0]).searchParams.get('token') ?? '';
      const cousinVerifyRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/magic-link/verify`, {
          method: 'POST',
          headers: {
            origin: CONTRACT_TEST_ORIGIN,
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ token: cousinToken }).toString(),
        }),
        env
      );
      expect(cousinVerifyRes.status).toBe(303);
      const cousinCookie = cookiePairFromSetCookie(extractSetCookies(cousinVerifyRes)[0] ?? '');

      const cousinMeRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/me`, { headers: { cookie: cousinCookie } }),
        env
      );
      const cousinMe = (await cousinMeRes.json()) as {
        session: { role: string };
        capabilities: { canEdit: boolean; canManageSite: boolean };
      };
      expect(cousinMe.session.role).toBe('editor');
      expect(cousinMe.capabilities.canEdit).toBe(true);
      expect(cousinMe.capabilities.canManageSite).toBe(false);

      // 9. read_backup agent token gets 200 on export and 403 on writes
      const backupTokRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/admin/agent-tokens`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({ label: 'Nightly YAML backup', scope: 'read_backup' }),
        }),
        env
      );
      expect(backupTokRes.status).toBe(201);
      const { plaintext_secret: backupSecret } = (await backupTokRes.json()) as {
        plaintext_secret: string;
      };

      const exportRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/export/yaml`, {
          headers: { authorization: `Bearer ${backupSecret}` },
        }),
        env
      );
      expect(exportRes.status).toBe(200);

      const backupWriteRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${backupSecret}`,
          },
          body: JSON.stringify({
            data: arthur,
            summary: 'Should be rejected for read_backup scope',
            has_primary_source: true,
          }),
        }),
        env
      );
      expect(backupWriteRes.status).toBe(403);

      // 10. Static ASSETS fallback serves SPA on routes, SVG on /favicon.svg, and NEVER HTML on missing /favicon.ico or missing assets
      const spaRes = await worker.fetch(new Request(`${CONTRACT_TEST_ORIGIN}/people`), env);
      expect(spaRes.status).toBe(200);
      expect(spaRes.headers.get('content-type')).toContain('text/html');

      const faviconSvgRes = await worker.fetch(new Request(`${CONTRACT_TEST_ORIGIN}/favicon.svg`), env);
      expect(faviconSvgRes.status).toBe(200);
      expect(faviconSvgRes.headers.get('content-type')).toContain('image/svg+xml');

      const faviconIcoRes = await worker.fetch(new Request(`${CONTRACT_TEST_ORIGIN}/favicon.ico`), env);
      expect(faviconIcoRes.status).toBe(404);
      expect(faviconIcoRes.headers.get('content-type')).not.toContain('text/html');

      const missingJsRes = await worker.fetch(new Request(`${CONTRACT_TEST_ORIGIN}/assets/missing.js`), env);
      expect(missingJsRes.status).toBe(404);
      expect(missingJsRes.headers.get('content-type')).not.toContain('text/html');
    } finally {
      await fixture.dispose();
    }
  });

  it('persists magic-link rate limiting in D1 across per-request Worker fetch() invocations', async () => {
    const fixture = await createMiniflareFixture();
    try {
      const siteConfig = createSyntheticSiteConfig();
      const clock = new FixedClock('2026-07-01T09:00:00.000Z');
      const sentEmails: SendEmailMessageBuilder[] = [];
      const env: KinloomWorkerEnv = {
        DB: fixture.db,
        MEDIA_BUCKET: fixture.bucket,
        ASSETS: {
          async fetch(): Promise<Response> {
            return new Response('Not found', { status: 404 });
          },
        },
        SEND_EMAIL: {
          async send(message: SendEmailMessageBuilder): Promise<{ messageId: string }> {
            sentEmails.push(message);
            return { messageId: `<msg-${sentEmails.length}@familyloom.org>` };
          },
        },
        SESSION_SECRET: CONTRACT_SESSION_SECRET,
        BOOTSTRAP_ADMIN_EMAIL: 'founder@example.test',
        EMAIL_FROM: 'noreply@familyloom.org',
        ARCHIVE_MODE: 'private',
      };

      const worker = createCloudflareWorker({ siteConfig, clock });

      // 10 separate worker.fetch() calls instantiate 10 separate AuthService instances
      for (let i = 0; i < 10; i += 1) {
        const res = await worker.fetch(
          new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/magic-link/request`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: CONTRACT_TEST_ORIGIN,
            },
            body: JSON.stringify({ email: 'founder@example.test' }),
          }),
          env
        );
        expect(res.status).toBe(202);
      }
      expect(sentEmails).toHaveLength(10);

      // 11th worker.fetch() must be rate limited via D1
      const rateLimitedRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/magic-link/request`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
          },
          body: JSON.stringify({ email: 'founder@example.test' }),
        }),
        env
      );
      expect(rateLimitedRes.status).toBe(429);
      const errBody = (await rateLimitedRes.json()) as { error: { code: string } };
      expect(errBody.error.code).toBe('RATE_LIMITED');
      expect(sentEmails).toHaveLength(10);

      // Advancing clock past 1 hour allows new requests again
      clock.advanceMs(60 * 60 * 1000);
      const afterWindowRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/magic-link/request`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
          },
          body: JSON.stringify({ email: 'founder@example.test' }),
        }),
        env
      );
      expect(afterWindowRes.status).toBe(202);
      expect(sentEmails).toHaveLength(11);
    } finally {
      await fixture.dispose();
    }
  });

  it('guards R2 bundle cache against out-of-order concurrent writes and heals stale R2 reads from D1', async () => {
    const fixture = await createMiniflareFixture();
    try {
      const siteConfig = createSyntheticSiteConfig();
      const clock = new FixedClock('2026-08-05T10:00:00.000Z');
      const repo = createD1ArchiveRepository(fixture.db, { privacyConfig: siteConfig.privacy });
      const author = {
        author_id: 'admin@example.test',
        author_name: 'Admin',
        author_type: 'human' as const,
      };

      const p1 = createSyntheticHistoricalPerson({ id: 'per_race_1', slug: 'race-one' });
      const p2 = createSyntheticHistoricalPerson({
        id: 'per_race_2',
        slug: 'race-two',
        full_name: 'Martha Alder',
        given_name: 'Martha',
      });

      const commit1 = await repo.commitAtomicMutations({
        batch_id: null,
        author,
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: p1.id,
            slug: p1.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Add person 1',
            has_primary_source: true,
            before_json: null,
            after_json: p1 as unknown as Record<string, unknown>,
          },
        ],
      });
      expect(commit1.kind).toBe('committed');
      const snapshot1 = await repo.loadActiveSnapshot();

      const commit2 = await repo.commitAtomicMutations({
        batch_id: null,
        author,
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: p2.id,
            slug: p2.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Add person 2',
            has_primary_source: true,
            before_json: null,
            after_json: p2 as unknown as Record<string, unknown>,
          },
        ],
      });
      expect(commit2.kind).toBe('committed');
      const snapshot2 = await repo.loadActiveSnapshot();

      // 1. Interleaved concurrent race: rev 2 lands in R2 right between rev 1's head() and put()
      const cacheRev2 = new R2IncrementalPatchBundleCache({
        bucket: fixture.bucket,
        siteConfig,
        clock,
        mode: 'private',
      });
      let injectedRace = false;
      const racingBucket: R2Bucket = {
        head: (key) => fixture.bucket.head(key),
        get: (key, options) => fixture.bucket.get(key, options),
        delete: (keys) => fixture.bucket.delete(keys),
        put: async (key, value, options) => {
          if (!injectedRace) {
            injectedRace = true;
            await cacheRev2.rebuildAndStore(snapshot2);
          }
          return fixture.bucket.put(key, value, options);
        },
      };
      const cacheRev1 = new R2IncrementalPatchBundleCache({
        bucket: racingBucket,
        siteConfig,
        clock,
        mode: 'private',
      });

      const staleWriterResult = await cacheRev1.rebuildAndStore(snapshot1);
      expect(injectedRace).toBe(true);
      expect(staleWriterResult.revision_id).toBe(asRevisionId(2));

      // R2 must still hold revision 2 (never downgraded to revision 1)
      const headAfterRace = await fixture.bucket.head(DEFAULT_COMPILED_BUNDLE_KEY);
      expect(headAfterRace?.customMetadata?.['revision']).toBe('2');

      // Direct out-of-order write of rev 1 after rev 2 is also ignored
      const outOfOrderResult = await cacheRev2.rebuildAndStore(snapshot1);
      expect(outOfOrderResult.revision_id).toBe(asRevisionId(2));
      expect((await fixture.bucket.head(DEFAULT_COMPILED_BUNDLE_KEY))?.customMetadata?.['revision']).toBe(
        '2'
      );

      // 2. Stale R2 read healing via createCloudflareWorker:
      // Reset R2 to rev 1 while D1 is at rev 2, then verify both plain GET and stale If-None-Match heal R2 to rev 2
      await fixture.bucket.delete(DEFAULT_COMPILED_BUNDLE_KEY);
      const staleSeedCache = new R2IncrementalPatchBundleCache({
        bucket: fixture.bucket,
        siteConfig,
        clock,
        mode: 'private',
      });
      const seededStale = await staleSeedCache.rebuildAndStore(snapshot1);
      expect(seededStale.revision_id).toBe(asRevisionId(1));

      await repo.upsertUser({
        email: 'admin@example.test',
        display_name: 'Admin',
        role: 'admin',
        added_by: 'bootstrap',
        added_at: clock.nowIso(),
        last_login_at: clock.nowIso(),
      });
      const adminToken = await signSessionToken({
        secret: CONTRACT_SESSION_SECRET,
        clock,
        ttlSeconds: 3600,
        payload: { kind: 'user', email: 'admin@example.test', display_name: 'Admin', role: 'admin' },
      });
      const adminCookie = `__Host-kinloom_session=${adminToken}`;

      const env: KinloomWorkerEnv = {
        DB: fixture.db,
        MEDIA_BUCKET: fixture.bucket,
        SESSION_SECRET: CONTRACT_SESSION_SECRET,
        ARCHIVE_MODE: 'private',
      };
      const worker = createCloudflareWorker({ siteConfig, clock });

      // Client sends If-None-Match matching stale R2 rev 1 ETag -> must NOT get stale 304, must heal to rev 2
      const healedRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/bundle`, {
          headers: { cookie: adminCookie, 'if-none-match': seededStale.etag },
        }),
        env
      );
      expect(healedRes.status).toBe(200);
      expect(healedRes.headers.get('etag')).toMatch(/^"r2-[a-f0-9]{8}"$/);
      const healedBundle = (await healedRes.json()) as ArchiveBundle;
      expect(healedBundle.meta.max_revision_id).toBe(2);
      expect(healedBundle.people.map((p) => p.id)).toEqual(['per_race_1', 'per_race_2']);

      // R2 object is now healed to revision 2
      const healedHead = await fixture.bucket.head(DEFAULT_COMPILED_BUNDLE_KEY);
      expect(healedHead?.customMetadata?.['revision']).toBe('2');
    } finally {
      await fixture.dispose();
    }
  });

  it('rebuilds and redacts living people when ARCHIVE_MODE switches from private to public without a new revision', async () => {
    const fixture = await createMiniflareFixture();
    try {
      const siteConfig = createSyntheticSiteConfig();
      const clock = new FixedClock('2026-08-01T10:00:00.000Z');
      const repo = createD1ArchiveRepository(fixture.db, { privacyConfig: siteConfig.privacy });

      const livingPerson = createSyntheticLivingPerson({
        id: 'per_mode_switch_living',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
      });
      const commit = await repo.commitAtomicMutations({
        batch_id: asBatchId('batch_mode_switch'),
        author: { author_id: 'admin@example.test', author_name: 'Admin', author_type: 'human' },
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: livingPerson.id,
            slug: livingPerson.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed synthetic living person',
            has_primary_source: true,
            before_json: null,
            after_json: livingPerson as unknown as Record<string, unknown>,
          },
        ],
      });
      expect(commit.kind).toBe('committed');

      await repo.upsertUser({
        email: 'admin@example.test',
        display_name: 'Admin',
        role: 'admin',
        added_by: 'bootstrap',
        added_at: clock.nowIso(),
        last_login_at: clock.nowIso(),
      });
      const adminToken = await signSessionToken({
        secret: CONTRACT_SESSION_SECRET,
        clock,
        ttlSeconds: 3600,
        payload: { kind: 'user', email: 'admin@example.test', display_name: 'Admin', role: 'admin' },
      });
      const adminCookie = `__Host-kinloom_session=${adminToken}`;

      const worker = createCloudflareWorker({ siteConfig, clock });

      // 1. Warm R2 cache in private mode via authenticated GET /api/bundle
      const privateEnv: KinloomWorkerEnv = {
        DB: fixture.db,
        MEDIA_BUCKET: fixture.bucket,
        SESSION_SECRET: CONTRACT_SESSION_SECRET,
        ARCHIVE_MODE: 'private',
      };
      const privRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/bundle`, { headers: { cookie: adminCookie } }),
        privateEnv
      );
      expect(privRes.status).toBe(200);
      const privEtag = privRes.headers.get('etag') ?? '';
      const privBundle = (await privRes.json()) as ArchiveBundle;
      expect(privBundle.meta.build_mode).toBe('private');
      expect(privBundle.people.find((p) => p.id === livingPerson.id)?.full_name).toBe('Sidney Jones');
      expect((await fixture.bucket.head(DEFAULT_COMPILED_BUNDLE_KEY))?.customMetadata?.['build_mode']).toBe(
        'private'
      );

      // 2. Switch ARCHIVE_MODE to public on the same D1 + R2 bindings at the same revision
      const publicEnv: KinloomWorkerEnv = {
        DB: fixture.db,
        MEDIA_BUCKET: fixture.bucket,
        SESSION_SECRET: CONTRACT_SESSION_SECRET,
        ARCHIVE_MODE: 'public',
      };

      // Unauthenticated GET /api/bundle (even with private ETag in If-None-Match) must rebuild in public mode
      const pubRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/bundle`, {
          headers: { 'if-none-match': privEtag },
        }),
        publicEnv
      );
      expect(pubRes.status).toBe(200);
      const pubEtag = pubRes.headers.get('etag') ?? '';
      expect(pubEtag).not.toBe(privEtag);
      const pubBundle = (await pubRes.json()) as ArchiveBundle;
      expect(pubBundle.meta.build_mode).toBe('public');
      expect(pubBundle.people.find((p) => p.id === livingPerson.id)?.full_name).not.toBe('Sidney Jones');
      expect((await fixture.bucket.head(DEFAULT_COMPILED_BUNDLE_KEY))?.customMetadata?.['build_mode']).toBe(
        'public'
      );
    } finally {
      await fixture.dispose();
    }
  });

  it('uses incremental R2 bundle patching on warm writes and falls back to full rebuild on cache miss', async () => {
    const fixture = await createMiniflareFixture();
    try {
      const siteConfig = createSyntheticSiteConfig();
      const clock = new FixedClock('2026-08-01T10:00:00.000Z');
      const repo = createD1ArchiveRepository(fixture.db, { privacyConfig: siteConfig.privacy });
      const cache = new R2IncrementalPatchBundleCache({
        bucket: fixture.bucket,
        siteConfig,
        clock,
        mode: 'private',
      });

      const p1 = createSyntheticHistoricalPerson({ id: 'per_r2_1', slug: 'r2-one' });
      const p2 = createSyntheticHistoricalPerson({
        id: 'per_r2_2',
        slug: 'r2-two',
        full_name: 'Hannah Alder',
        given_name: 'Hannah',
      });

      const commit1 = await repo.commitAtomicMutations({
        batch_id: asBatchId('batch_r2_1'),
        author: { author_id: 'admin@example.test', author_name: 'Admin', author_type: 'human' },
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: p1.id,
            slug: p1.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Add first person',
            has_primary_source: true,
            before_json: null,
            after_json: p1 as unknown as Record<string, unknown>,
          },
        ],
      });
      expect(commit1.kind).toBe('committed');

      // Cold miss -> rebuildAndStore
      expect((await cache.getCached(null)).status).toBe('miss');
      const snapshot1 = await repo.loadActiveSnapshot();
      const coldBuilt = await cache.rebuildAndStore(snapshot1);
      expect(coldBuilt.etag).toMatch(/^"r1-[a-f0-9]{8}"$/);
      expect(cache.rebuildCount).toBe(1);
      expect(cache.incrementalPatchCount).toBe(0);

      // Warm cache -> incremental applyMutationsAndStore
      const commit2 = await repo.commitAtomicMutations({
        batch_id: null,
        author: { author_id: 'admin@example.test', author_name: 'Admin', author_type: 'human' },
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: p2.id,
            slug: p2.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Add second person',
            has_primary_source: true,
            before_json: null,
            after_json: p2 as unknown as Record<string, unknown>,
          },
        ],
      });
      expect(commit2.kind).toBe('committed');
      let patchedEtag = '';
      if (commit2.kind === 'committed') {
        const prevBundle = JSON.parse(String(coldBuilt.body)) as ArchiveBundle;
        const patched = await cache.applyMutationsAndStore(prevBundle, commit2.revisions);
        patchedEtag = patched.etag;
        expect(patched.etag).toMatch(/^"r2-[a-f0-9]{8}"$/);
        expect(cache.rebuildCount).toBe(1);
        expect(cache.incrementalPatchCount).toBe(1);
      }

      // Verify R2 stored metadata & ETag short-circuit without downloading body
      const notMod = await cache.getCached(patchedEtag);
      expect(notMod).toEqual({ status: 'not_modified', etag: patchedEtag });

      // Changing siteConfig must bust both R2 cache and HTTP 304 ETag
      const updatedConfig = {
        ...siteConfig,
        pronunciations: { Mercer: { phonetic: 'MER-ser' } },
      };
      const updatedCache = new R2IncrementalPatchBundleCache({
        bucket: fixture.bucket,
        siteConfig: updatedConfig,
        clock,
        mode: 'private',
      });
      const afterConfigChange = await updatedCache.getCached(patchedEtag);
      expect(afterConfigChange.status).toBe('miss');

      const hit = await cache.getCached('"r1"');
      expect(hit.status).toBe('hit');
      if (hit.status === 'hit') {
        expect(hit.object.revision_id).toBe(asRevisionId(2));
        const rawBytes = await readStreamToBytes(hit.object.body as ReadableStream<Uint8Array>);
        const parsed = JSON.parse(new TextDecoder().decode(rawBytes)) as ArchiveBundle;
        expect(parsed.people.map((p) => p.id)).toEqual(['per_r2_1', 'per_r2_2']);
      }
    } finally {
      await fixture.dispose();
    }
  });

  it('handles missing SEND_EMAIL binding gracefully and guards asset handler against HTML leaks', async () => {
    const sender = new CloudflareEmailSender({ fromEmail: 'noreply@familyloom.org' });
    await expect(
      sender.sendMagicLink({
        toEmail: 'member@example.test',
        siteTitle: 'Alder Archive',
        magicLinkUrl: 'https://archive.example.test/api/auth/magic-link/verify?token=abc12345',
        expiresMinutes: 15,
      })
    ).rejects.toMatchObject({
      status: 503,
      code: 'EMAIL_SENDER_UNCONFIGURED',
    });

    const mime = buildMagicLinkMimeMessage({
      fromEmail: 'noreply@familyloom.org',
      toEmail: 'member@example.test',
      siteTitle: 'Alder\r\nBcc: evil@example.test',
      magicLinkUrl: 'https://archive.example.test/api/auth/magic-link/verify?token=abc12345',
      expiresMinutes: 15,
      now: new Date('2026-07-01T00:00:00.000Z'),
    });
    expect(mime).not.toContain('\r\nBcc:');
    expect(mime).toContain('To: member@example.test\r\n');

    const assetHandler = createCloudflareAssetHandler();
    const api404 = await assetHandler.fetch(new Request(`${CONTRACT_TEST_ORIGIN}/api/unknown`));
    expect(api404.status).toBe(404);
    expect(api404.headers.get('content-type')).toContain('text/plain');

    const media404 = await assetHandler.fetch(new Request(`${CONTRACT_TEST_ORIGIN}/media/missing.jpg`));
    expect(media404.status).toBe(404);
    expect(media404.headers.get('content-type')).toContain('text/plain');

    const source404 = await assetHandler.fetch(new Request(`${CONTRACT_TEST_ORIGIN}/sources/missing.pdf`));
    expect(source404.status).toBe(404);
    expect(source404.headers.get('content-type')).toContain('text/plain');

    // Regression check: conditional 304 Not Modified on static CSS/JS assets must pass through as 304, never 404.
    const conditionalAssetHandler = createCloudflareAssetHandler({
      async fetch() {
        return new Response(null, {
          status: 304,
          headers: { etag: '"css-hash-1"' },
        });
      },
    });
    const css304 = await conditionalAssetHandler.fetch(
      new Request(`${CONTRACT_TEST_ORIGIN}/assets/index-abc.css`, {
        headers: { 'if-none-match': '"css-hash-1"' },
      })
    );
    expect(css304.status).toBe(304);
    expect(css304.headers.get('etag')).toBe('"css-hash-1"');
  });

  it('serves nested /media/* and /sources/* pre-seeded R2 objects without custom sha256 metadata and auth-gates /data/*', async () => {
    const fixture = await createMiniflareFixture();
    try {
      const clock = new FixedClock('2026-07-02T12:00:00.000Z');
      const emailSender = new InMemoryEmailSender();
      const siteConfig = createSyntheticSiteConfig();

      // Upload pre-seeded R2 objects directly (matching wrangler r2 object put without customMetadata.sha256)
      await fixture.bucket.put(
        'media/photos/portrait-1900.jpg',
        new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]),
        {
          httpMetadata: { contentType: 'image/jpeg' },
        }
      );
      await fixture.bucket.put(
        'sources/memoir-1999.pdf',
        new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]),
        {
          httpMetadata: { contentType: 'application/pdf' },
        }
      );
      await fixture.bucket.put(
        'media/docs/deed-1880.pdf',
        new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]),
        {
          httpMetadata: { contentType: 'application/pdf' },
        }
      );

      const fakeAssets: Fetcher = {
        async fetch(input) {
          const reqUrl = new URL(
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
          );
          if (reqUrl.pathname === '/data/readings.json') {
            return new Response(JSON.stringify({ documents: { doc1: { pages: [] } } }), {
              status: 200,
              headers: { 'content-type': 'application/json; charset=utf-8' },
            });
          }
          if (reqUrl.pathname === '/index.html') {
            return new Response('<!doctype html><html><body>SPA</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            });
          }
          return new Response('Not Found', { status: 404 });
        },
      };

      const env: KinloomWorkerEnv = {
        DB: fixture.db,
        MEDIA_BUCKET: fixture.bucket,
        ASSETS: fakeAssets,
        SESSION_SECRET: CONTRACT_SESSION_SECRET,
        BOOTSTRAP_ADMIN_EMAIL: 'archivist@example.test',
        ARCHIVE_MODE: 'private',
      };

      const worker = createCloudflareWorker({ siteConfig, clock, emailSender });

      // Unauthenticated requests to /media/*, /sources/*, and /data/* must all fail with 401
      const unauthMedia = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/media/photos/portrait-1900.jpg`),
        env
      );
      expect(unauthMedia.status).toBe(401);
      const unauthSource = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/sources/memoir-1999.pdf`),
        env
      );
      expect(unauthSource.status).toBe(401);
      expect(unauthSource.headers.get('x-frame-options')).toBe('DENY');
      expect(unauthSource.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      const unauthReadings = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/data/readings.json`),
        env
      );
      expect(unauthReadings.status).toBe(401);

      // Sign in as bootstrap admin
      const reqLink = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/magic-link/request`, {
          method: 'POST',
          headers: { origin: CONTRACT_TEST_ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'archivist@example.test' }),
        }),
        env
      );
      expect(reqLink.status).toBe(202);
      const sentLink = emailSender.sentMessages[0]?.magicLinkUrl;
      expect(sentLink).toBeDefined();

      const verifyToken = new URL(sentLink!).searchParams.get('token') ?? '';
      const verifyRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/magic-link/verify`, {
          method: 'POST',
          headers: {
            origin: CONTRACT_TEST_ORIGIN,
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ token: verifyToken }).toString(),
        }),
        env
      );
      expect(verifyRes.status).toBe(303);
      const cookie = cookiePairFromSetCookie(extractSetCookies(verifyRes)[0] ?? '');
      expect(cookie).toContain('kinloom_session=');

      // Nested /media/photos/... returns 200 with ETag, bytes, and DENY + sandbox CSP
      const mediaRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/media/photos/portrait-1900.jpg`, { headers: { cookie } }),
        env
      );
      expect(mediaRes.status).toBe(200);
      expect(mediaRes.headers.get('content-type')).toBe('image/jpeg');
      expect(mediaRes.headers.get('x-frame-options')).toBe('DENY');
      expect(mediaRes.headers.get('content-security-policy')).toBe(MEDIA_CONTENT_SECURITY_POLICY);
      expect(mediaRes.headers.get('etag')).toBeTruthy();
      expect((await mediaRes.arrayBuffer()).byteLength).toBe(8);

      // Nested /media/docs/*.pdf returns 200 with SAMEORIGIN + same-origin-only PDF CSP
      const pdfMediaRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/media/docs/deed-1880.pdf`, { headers: { cookie } }),
        env
      );
      expect(pdfMediaRes.status).toBe(200);
      expect(pdfMediaRes.headers.get('content-type')).toBe('application/pdf');
      expect(pdfMediaRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
      expect(pdfMediaRes.headers.get('content-security-policy')).toBe(PDF_MEDIA_CONTENT_SECURITY_POLICY);
      expect(pdfMediaRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(pdfMediaRes.headers.get('content-disposition')).toBe('inline');
      expect((await pdfMediaRes.arrayBuffer()).byteLength).toBe(8);

      // /sources/... PDF supports HTTP 206 byte range streaming with SAMEORIGIN + PDF CSP
      const sourceRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/sources/memoir-1999.pdf`, {
          headers: { cookie, range: 'bytes=0-3' },
        }),
        env
      );
      expect(sourceRes.status).toBe(206);
      expect(sourceRes.headers.get('content-range')).toBe('bytes 0-3/8');
      expect(sourceRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
      expect(sourceRes.headers.get('content-security-policy')).toBe(PDF_MEDIA_CONTENT_SECURITY_POLICY);
      expect(sourceRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(new TextDecoder().decode(await sourceRes.arrayBuffer())).toBe('%PDF');

      // Traversal attempt must return 404 with DENY
      const traversalRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/media/photos/%2e%2e/%2e%2e/compiled/archive.json`, {
          headers: { cookie },
        }),
        env
      );
      expect(traversalRes.status).toBe(404);
      expect(traversalRes.headers.get('x-frame-options')).toBe('DENY');

      // Auth-gated /data/readings.json and SPA HTML stay strictly DENY + frame-ancestors 'none'
      const readingsRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/data/readings.json`, { headers: { cookie } }),
        env
      );
      expect(readingsRes.status).toBe(200);
      expect(readingsRes.headers.get('x-frame-options')).toBe('DENY');
      expect(readingsRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(await readingsRes.json()).toEqual({ documents: { doc1: { pages: [] } } });

      const spaRes = await worker.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/`, { headers: { cookie } }),
        env
      );
      expect(spaRes.status).toBe(200);
      expect(spaRes.headers.get('x-frame-options')).toBe('DENY');
      expect(spaRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    } finally {
      await fixture.dispose();
    }
  });

  it('sends structured EmailMessageBuilder payloads with text and html, sanitizes input, and maps SEND_EMAIL failures to 502 EMAIL_DELIVERY_FAILED', async () => {
    const captured: SendEmailMessageBuilder[] = [];
    const magicLinkUrl =
      'https://archive.example.test/api/auth/magic-link/verify?token=secret_tok_123&next=%2Fpeople';

    const sender = new CloudflareEmailSender({
      fromEmail: 'noreply@familyloom.org',
      binding: {
        async send(message) {
          captured.push(message);
          return { messageId: '<ok@familyloom.org>' };
        },
      },
    });

    await sender.sendMagicLink({
      toEmail: 'member@example.test\r\nBcc: evil@example.test',
      siteTitle: 'Alder & <Oak>\r\nSubject: Injected',
      magicLinkUrl,
      expiresMinutes: 15,
    });

    expect(captured).toHaveLength(1);
    const msg = captured[0]!;
    expect(msg.from).toEqual({
      email: 'noreply@familyloom.org',
      name: 'Alder & <Oak> Subject: Injected',
    });
    expect(msg.to).toBe('member@example.test Bcc: evil@example.test');
    expect(msg.subject).toBe('Sign in to Alder & <Oak> Subject: Injected');
    expect(msg.subject).not.toContain('\r');
    expect(msg.subject).not.toContain('\n');
    expect(msg.text).toContain(magicLinkUrl);
    expect(msg.text).toContain('select Continue on the confirmation page');
    expect(msg.text).toContain('expires in 15 minutes');
    expect(msg.html).toContain('Alder &amp; &lt;Oak&gt; Subject: Injected');
    expect(msg.html).toContain('select Continue on the confirmation page');
    expect(msg.html).toContain(
      'https://archive.example.test/api/auth/magic-link/verify?token=secret_tok_123&amp;next=%2Fpeople'
    );
    expect(msg.html).not.toContain('<Oak>');
    expect(msg.headers).toEqual({ 'Auto-Submitted': 'auto-generated' });
    expect(msg.html).toContain('prefers-color-scheme: dark');
    expect(msg.html).toContain('#F5EFE2');
    expect(msg.html).toContain('#FCF9F2');
    expect(msg.html).toContain('#1B2A41');
    expect(msg.html).toContain('<v:roundrect');

    // Default sender uses noreply@kinloom.org, and non-ASCII site titles are RFC-2047 Base64 encoded
    const defaultCaptured: SendEmailMessageBuilder[] = [];
    const defaultSender = new CloudflareEmailSender({
      binding: {
        async send(message) {
          defaultCaptured.push(message);
          return { messageId: '<ok@kinloom.org>' };
        },
      },
    });
    await defaultSender.sendMagicLink({
      toEmail: 'reader@example.test',
      siteTitle: 'Müller & Çelik Family Archive — 家族',
      magicLinkUrl,
      expiresMinutes: 15,
    });
    expect(defaultCaptured).toHaveLength(1);
    const defaultMsg = defaultCaptured[0]!;
    expect(defaultMsg.from).toEqual({
      email: 'noreply@kinloom.org',
      name: expect.stringMatching(/^=\?UTF-8\?B\?.*\?=$/),
    });
    expect(defaultMsg.subject).toMatch(/^=\?UTF-8\?B\?.*\?=$/);
    expect(defaultMsg.headers).toEqual({ 'Auto-Submitted': 'auto-generated' });

    const nonAsciiMime = buildMagicLinkMimeMessage({
      fromEmail: 'noreply@kinloom.org',
      toEmail: 'reader@example.test',
      siteTitle: 'Müller Family Archive',
      magicLinkUrl,
      expiresMinutes: 15,
    });
    expect(nonAsciiMime).toContain('From: =?UTF-8?B?');
    expect(nonAsciiMime).toContain('Subject: =?UTF-8?B?');
    expect(nonAsciiMime).toContain('Auto-Submitted: auto-generated\r\n');

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failingSender = new CloudflareEmailSender({
        fromEmail: 'noreply@familyloom.org',
        binding: {
          async send() {
            throw new Error(`Email service rejected request for ${magicLinkUrl}`);
          },
        },
      });

      await expect(
        failingSender.sendMagicLink({
          toEmail: 'member@example.test',
          siteTitle: 'Alder Archive',
          magicLinkUrl,
          expiresMinutes: 15,
        })
      ).rejects.toMatchObject({
        status: 502,
        code: 'EMAIL_DELIVERY_FAILED',
      });

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = String(errorSpy.mock.calls[0]?.[0] ?? '');
      expect(logged).toContain('SEND_EMAIL binding delivery failed');
      expect(logged).toContain('[redacted]');
      expect(logged).not.toContain('secret_tok_123');

      // End-to-end Worker HTTP response maps upstream SEND_EMAIL errors to 502 instead of 500
      const fixture = await createMiniflareFixture();
      try {
        const siteConfig = createSyntheticSiteConfig();
        const clock = new FixedClock('2026-07-03T10:00:00.000Z');
        const worker = createCloudflareWorker({ siteConfig, clock });
        const env: KinloomWorkerEnv = {
          DB: fixture.db,
          MEDIA_BUCKET: fixture.bucket,
          SEND_EMAIL: {
            async send() {
              throw new Error('Upstream Cloudflare Email Service error');
            },
          },
          SESSION_SECRET: CONTRACT_SESSION_SECRET,
          BOOTSTRAP_ADMIN_EMAIL: 'founder@example.test',
          EMAIL_FROM: 'noreply@familyloom.org',
          ARCHIVE_MODE: 'private',
        };

        const res = await worker.fetch(
          new Request(`${CONTRACT_TEST_ORIGIN}/api/auth/magic-link/request`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: CONTRACT_TEST_ORIGIN,
            },
            body: JSON.stringify({ email: 'founder@example.test' }),
          }),
          env
        );
        expect(res.status).toBe(502);
        const body = (await res.json()) as { error: { code: string; message: string } };
        expect(body.error.code).toBe('EMAIL_DELIVERY_FAILED');
        expect(body.error.message).toBe('Unable to send sign-in email right now. Please try again later.');
      } finally {
        await fixture.dispose();
      }
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('maps Cloudflare recipient rejections (E_RECIPIENT_PLAN_RESTRICTED) to 502 EMAIL_RECIPIENT_NOT_ALLOWED and logs the code', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const sender = new CloudflareEmailSender({
        fromEmail: 'noreply@familyloom.org',
        binding: {
          async send() {
            throw Object.assign(new Error('Recipient not allowed by plan'), {
              code: 'E_RECIPIENT_PLAN_RESTRICTED',
            });
          },
        },
      });

      await expect(
        sender.sendMagicLink({
          toEmail: 'alice.example@example.com',
          siteTitle: 'Alder Archive',
          magicLinkUrl: 'https://archive.example.test/api/auth/magic-link/verify?token=tok_abc',
          expiresMinutes: 15,
        })
      ).rejects.toMatchObject({
        status: 502,
        code: 'EMAIL_RECIPIENT_NOT_ALLOWED',
        message:
          'This archive cannot send sign-in email to that address yet. Ask the archive owner for help.',
      });

      expect(String(errorSpy.mock.calls[0]?.[0] ?? '')).toBe(
        '[kinloom/worker] SEND_EMAIL binding delivery failed (E_RECIPIENT_PLAN_RESTRICTED): Recipient not allowed by plan'
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('delivers buildMagicLinkEmailMessage payloads through Miniflare native SEND_EMAIL binding', async () => {
    const payload = buildMagicLinkEmailMessage({
      fromEmail: 'noreply@familyloom.org',
      toEmail: 'founder@example.test',
      siteTitle: 'Alder Family Archive',
      magicLinkUrl: 'https://archive.example.test/api/auth/magic-link/verify?token=mf_token_001',
      expiresMinutes: 15,
    });

    const { mf } = await ensureSharedWorkerMiniflare();
    const res = (await mf.dispatchFetch('http://localhost/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    } as Parameters<typeof mf.dispatchFetch>[1])) as unknown as Response;
    expect(res.status).toBe(200);
    const data = (await res.json()) as { messageId?: string };
    expect(data.messageId).toMatch(/^<[^@]+@familyloom\.org>$/);
  });

  it('serves GET /privacy as unauthenticated 200 text/html in private mode using siteConfig metadata', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const worker = createCloudflareWorker({ siteConfig });
    const env = {
      ARCHIVE_MODE: 'private',
      SESSION_SECRET: CONTRACT_SESSION_SECRET,
    } as KinloomWorkerEnv;

    const res = await worker.fetch(new Request(`${CONTRACT_TEST_ORIGIN}/privacy`), env);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    const html = await res.text();
    expect(html).toContain(`<title>Privacy Policy | ${siteConfig.site.title}</title>`);
    expect(html).toContain(siteConfig.site.familyName);
    expect(html).toContain('non-commercial, private family history archive');
    expect(html).toContain('zero advertisements');
    expect(html).toContain('zero tracking pixels');

    const headRes = await worker.fetch(
      new Request(`${CONTRACT_TEST_ORIGIN}/privacy`, { method: 'HEAD' }),
      env
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await headRes.text()).toBe('');
  });

  it('D1PronunciationLexiconStore returns {} before migration and persists/updates/deletes after 0002_pronunciations.sql', async () => {
    const { mf } = await ensureSharedWorkerMiniflare();
    {
      const db = (await mf.getD1Database('PRON_UNMIGRATED_DB')) as unknown as D1Database;
      await db.prepare('DROP TABLE IF EXISTS pronunciation_lexicon').run();
      const store = new D1PronunciationLexiconStore(db);

      // Before migration 0002, list() degrades gracefully to {}
      expect(await store.list()).toEqual({});

      // Apply migration 0002
      await applySqlScript(db, PRONUNCIATIONS_MIGRATION_SQL);

      const saved = await store.upsert(
        'Mercer',
        { phonetic: 'MER-ser', language: 'en-US', audio_url: '/media/pronunciation-abc123.wav' },
        'editor@example.test',
        '2026-07-01T12:00:00.000Z'
      );
      expect(saved).toEqual({
        phonetic: 'MER-ser',
        language: 'en-US',
        audio_url: '/media/pronunciation-abc123.wav',
      });
      expect(await store.list()).toEqual({
        Mercer: {
          phonetic: 'MER-ser',
          language: 'en-US',
          audio_url: '/media/pronunciation-abc123.wav',
        },
      });

      // Upsert existing term updates in place
      await store.upsert(
        'Mercer',
        { phonetic: 'MUR-sur', ipa: 'ˈmɜːrsər' },
        'editor@example.test',
        '2026-07-01T12:05:00.000Z'
      );
      expect(await store.list()).toEqual({
        Mercer: { phonetic: 'MUR-sur', ipa: 'ˈmɜːrsər' },
      });

      // Delete removes entry
      await store.delete('Mercer');
      expect(await store.list()).toEqual({});

      // Apply migration 0003 and verify provenance + variants persistence
      await applySqlScript(db, PRONUNCIATIONS_PROVENANCE_MIGRATION_SQL);
      const richSaved = await store.upsert(
        'Zeeland, Netherlands',
        {
          phonetic: 'ZAY-lahnt',
          ipa: '/ˈzeː.lɑnt/',
          language: 'nl',
          region: 'Netherlands',
          source_label: 'Wiktionary (Dutch IPA)',
          source_url: 'https://en.wiktionary.org/wiki/Zeeland',
          variants: [
            {
              label: 'West Michigan',
              phonetic: 'ZEE-lund',
              ipa: '/ˈziː.lənd/',
              language: 'en-US',
            },
          ],
        },
        'editor@example.test',
        '2026-07-01T12:10:00.000Z'
      );
      expect(richSaved.source_label).toBe('Wiktionary (Dutch IPA)');
      expect(richSaved.variants).toHaveLength(1);
      expect(await store.list()).toEqual({
        'Zeeland, Netherlands': {
          phonetic: 'ZAY-lahnt',
          ipa: '/ˈzeː.lɑnt/',
          language: 'nl',
          region: 'Netherlands',
          source_label: 'Wiktionary (Dutch IPA)',
          source_url: 'https://en.wiktionary.org/wiki/Zeeland',
          variants: [
            {
              label: 'West Michigan',
              phonetic: 'ZEE-lund',
              ipa: '/ˈziː.lənd/',
              language: 'en-US',
            },
          ],
        },
      });
    }
  });

  it('caches public /podcast SEO episodes across per-request createCloudflareWorker().fetch() calls via per-D1Database WeakMap without extra cold D1 round-trips', async () => {
    const fixture = await createMiniflareFixture();
    const clock = new FixedClock('2026-06-15T12:00:00.000Z');
    const baseSiteConfig = createSyntheticSiteConfig();
    const { referenceYear: _ignoredRefYear, ...basePrivacyWithoutFixedYear } = baseSiteConfig.privacy;
    const siteConfig = {
      ...baseSiteConfig,
      privacy: {
        ...basePrivacyWithoutFixedYear,
        livingCutoffYears: 101,
      },
    };

    // Give this test a fresh D1Database handle identity and record every D1 SQL round-trip.
    const executedSql: string[] = [];
    const stmtSql = new WeakMap<object, string>();
    const rawStmtMap = new WeakMap<object, ReturnType<D1Database['prepare']>>();
    const wrapStmt = (
      raw: ReturnType<D1Database['prepare']>,
      sql: string
    ): ReturnType<D1Database['prepare']> => {
      const wrapped: ReturnType<D1Database['prepare']> = {
        bind: (...values: unknown[]) => wrapStmt(raw.bind(...values), sql),
        first: <T = Record<string, unknown>>(column?: string) => {
          executedSql.push(sql);
          return column !== undefined ? raw.first<T>(column) : raw.first<T>();
        },
        run: () => {
          executedSql.push(sql);
          return raw.run();
        },
        all: <T = Record<string, unknown>>() => {
          executedSql.push(sql);
          return raw.all<T>();
        },
      };
      stmtSql.set(wrapped, sql);
      rawStmtMap.set(wrapped, raw);
      return wrapped;
    };
    const trackedDb: D1Database = {
      prepare: (query: string) => wrapStmt(fixture.db.prepare(query), query),
      batch: <T = unknown>(statements: readonly ReturnType<D1Database['prepare']>[]) => {
        for (const stmt of statements) {
          executedSql.push(`BATCH:${stmtSql.get(stmt) ?? 'unknown'}`);
        }
        return fixture.db.batch<T>(statements.map((stmt) => rawStmtMap.get(stmt) ?? stmt));
      },
      exec: (query: string) => fixture.db.exec(query),
    };

    const repo = createD1ArchiveRepository(trackedDb, {
      privacyConfig: siteConfig.privacy,
      clock,
    });
    const nowIso = clock.nowIso();
    await repo.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso,
      operations: [
        {
          entity_type: 'person',
          entity_id: 'per_worker_podcast_deceased',
          slug: 'arthur-alder',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_worker_podcast_deceased',
            slug: 'arthur-alder',
            given_name: 'Arthur',
            surname: 'Alder',
            full_name: 'Arthur Alder',
            birth_edtf: '1880',
            death_edtf: '1950',
            is_living: false,
          },
        },
        {
          entity_type: 'person',
          entity_id: 'per_worker_podcast_living',
          slug: 'sidney-jones',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living person',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'per_worker_podcast_living',
            slug: 'sidney-jones',
            given_name: 'Sidney',
            surname: 'Jones',
            full_name: 'Sidney Jones',
            birth_edtf: '1992',
            is_living: true,
          },
        },
        {
          entity_type: 'person',
          entity_id: 'per_worker_podcast_cutoff',
          slug: 'zhang-wei',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed cutoff boundary person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_worker_podcast_cutoff',
            slug: 'zhang-wei',
            given_name: 'Wei',
            surname: 'Zhang',
            full_name: 'Zhang Wei',
            birth_edtf: '1926',
            is_living: false,
          },
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_worker_podcast_deceased',
          slug: 'arthur-biography',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased podcast narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_worker_podcast_deceased',
            slug: 'arthur-biography',
            title: 'Arthur Alder Biography',
            kind: 'biography',
            subject_person_id: 'per_worker_podcast_deceased',
            person_ids: ['per_worker_podcast_deceased'],
            place_ids: [],
            body_md: 'A narrated biography of Arthur Alder.',
            updated_at: '2026-02-01T00:00:00Z',
            extensions: {
              narrative_audio: {
                file: '/media/audio/arthur.mp3',
                duration_seconds: 135,
              },
            },
          },
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_worker_podcast_living',
          slug: 'sidney-story',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living podcast narrative',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'nar_worker_podcast_living',
            slug: 'sidney-story',
            title: 'Sidney Jones Private Story',
            kind: 'biography',
            subject_person_id: 'per_worker_podcast_living',
            person_ids: ['per_worker_podcast_living'],
            place_ids: [],
            body_md: 'Private living story.',
            updated_at: '2026-02-01T00:00:00Z',
            extensions: {
              narrative_audio: {
                file: '/media/audio/sidney.mp3',
                duration_seconds: 90,
              },
            },
          },
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_worker_podcast_cutoff',
          slug: 'zhang-wei-memoir',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed cutoff boundary podcast narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_worker_podcast_cutoff',
            slug: 'zhang-wei-memoir',
            title: 'Zhang Wei Memoir',
            kind: 'biography',
            subject_person_id: 'per_worker_podcast_cutoff',
            person_ids: ['per_worker_podcast_cutoff'],
            place_ids: [],
            body_md: 'A narrated memoir at the living cutoff boundary.',
            updated_at: '2026-02-01T00:00:00Z',
            extensions: {
              narrative_audio: {
                file: '/media/audio/zhang-wei.mp3',
                duration_seconds: 110,
              },
            },
          },
        },
      ],
    });

    const htmlAssets: Fetcher = {
      fetch: async () =>
        new Response('<!doctype html><html><head><title>Archive</title></head><body>ok</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
    };

    const worker = createCloudflareWorker({
      siteConfig,
      clock,
      emailSender: new InMemoryEmailSender(),
      authProvider: new FakeAuthProvider(),
    });

    const baseEnv: KinloomWorkerEnv = {
      DB: trackedDb,
      MEDIA_BUCKET: fixture.bucket,
      ASSETS: htmlAssets,
      SESSION_SECRET: CONTRACT_SESSION_SECRET,
      ARCHIVE_MODE: 'public',
    };

    // Prime runtime config persistence so subsequent SQL assertions isolate /podcast queries.
    await worker.fetch!(new Request(`${CONTRACT_TEST_ORIGIN}/api/health`), baseEnv);

    // 1. Cold public GET /podcast: executes 1 batched entity+head query (no separate pre-check getHeadRevisionId).
    executedSql.length = 0;
    const coldRes = await worker.fetch!(new Request(`${CONTRACT_TEST_ORIGIN}/podcast`), baseEnv);
    expect(coldRes.status).toBe(200);
    const coldHtml = await coldRes.text();
    expect(coldHtml).toContain('"@type":"PodcastSeries"');
    expect(coldHtml).toContain('Arthur Alder Biography');
    expect(coldHtml).not.toContain('Sidney Jones');
    expect(coldHtml).not.toContain('Zhang Wei Memoir');
    const coldEntityScans = executedSql.filter((sql) => sql.includes('FROM entities'));
    const coldStandaloneHeadQueries = executedSql.filter(
      (sql) => !sql.startsWith('BATCH:') && sql.includes('FROM revisions')
    );
    expect(coldEntityScans).toHaveLength(1);
    expect(coldStandaloneHeadQueries).toHaveLength(0);

    // 2. Warm public GET /podcast across a fresh createKinloomServer() call: hits per-D1Database WeakMap cache
    //    with 0 entity scans and only 1 lightweight getHeadRevisionId query.
    executedSql.length = 0;
    const warmRes = await worker.fetch!(new Request(`${CONTRACT_TEST_ORIGIN}/podcast`), baseEnv);
    expect(warmRes.status).toBe(200);
    const warmHtml = await warmRes.text();
    expect(warmHtml).toContain('Arthur Alder Biography');
    expect(warmHtml).not.toContain('Sidney Jones');
    expect(warmHtml).not.toContain('Zhang Wei Memoir');
    expect(executedSql.filter((sql) => sql.includes('FROM entities'))).toHaveLength(0);
    expect(
      executedSql.filter((sql) => !sql.startsWith('BATCH:') && sql.includes('FROM revisions'))
    ).toHaveLength(1);

    // 3. Revision bump invalidates the WeakMap cache and reflects the newly committed episode.
    await repo.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: clock.nowIso(),
      operations: [
        {
          entity_type: 'narrative',
          entity_id: 'nar_worker_podcast_deceased_2',
          slug: 'arthur-letters',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed second deceased podcast narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_worker_podcast_deceased_2',
            slug: 'arthur-letters',
            title: 'Arthur Alder Letters',
            kind: 'biography',
            subject_person_id: 'per_worker_podcast_deceased',
            person_ids: ['per_worker_podcast_deceased'],
            place_ids: [],
            body_md: 'Narrated letters of Arthur Alder.',
            updated_at: '2026-02-02T00:00:00Z',
            extensions: {
              narrative_audio: {
                file: '/media/audio/arthur-letters.mp3',
                duration_seconds: 150,
              },
            },
          },
        },
      ],
    });

    executedSql.length = 0;
    const afterBumpRes = await worker.fetch!(new Request(`${CONTRACT_TEST_ORIGIN}/podcast`), baseEnv);
    expect(afterBumpRes.status).toBe(200);
    const afterBumpHtml = await afterBumpRes.text();
    expect(afterBumpHtml).toContain('Arthur Alder Biography');
    expect(afterBumpHtml).toContain('Arthur Alder Letters');
    expect(executedSql.filter((sql) => sql.includes('FROM entities'))).toHaveLength(1);

    // Warm hit at the new revision skips entity scans again.
    executedSql.length = 0;
    const afterBumpWarmRes = await worker.fetch!(new Request(`${CONTRACT_TEST_ORIGIN}/podcast`), baseEnv);
    expect(afterBumpWarmRes.status).toBe(200);
    expect(executedSql.filter((sql) => sql.includes('FROM entities'))).toHaveLength(0);

    // 4. Year rollover invalidates cache and re-evaluates living-cutoff privacy without an extra head query.
    clock.setIso('2028-06-15T12:00:00.000Z');
    executedSql.length = 0;
    const rolloverRes = await worker.fetch!(new Request(`${CONTRACT_TEST_ORIGIN}/podcast`), baseEnv);
    expect(rolloverRes.status).toBe(200);
    const rolloverHtml = await rolloverRes.text();
    expect(rolloverHtml).toContain('Zhang Wei Memoir');
    expect(rolloverHtml).not.toContain('Sidney Jones');
    expect(executedSql.filter((sql) => sql.includes('FROM entities'))).toHaveLength(1);
    expect(
      executedSql.filter((sql) => !sql.startsWith('BATCH:') && sql.includes('FROM revisions'))
    ).toHaveLength(0);

    // 5. Different privacy config on the same D1Database uses an isolated cache key.
    const stricterWorker = createCloudflareWorker({
      siteConfig: {
        ...siteConfig,
        privacy: {
          ...siteConfig.privacy,
          livingCutoffYears: 110,
        },
      },
      clock,
      emailSender: new InMemoryEmailSender(),
      authProvider: new FakeAuthProvider(),
    });
    executedSql.length = 0;
    const stricterRes = await stricterWorker.fetch!(new Request(`${CONTRACT_TEST_ORIGIN}/podcast`), baseEnv);
    expect(stricterRes.status).toBe(200);
    const stricterHtml = await stricterRes.text();
    expect(stricterHtml).toContain('Arthur Alder Biography');
    expect(stricterHtml).not.toContain('Zhang Wei Memoir');
    expect(executedSql.filter((sql) => sql.includes('FROM entities'))).toHaveLength(1);

    // 6. Private mode stays redacted and never scans entities or populates the cache.
    executedSql.length = 0;
    const privateRes = await worker.fetch!(new Request(`${CONTRACT_TEST_ORIGIN}/podcast`), {
      ...baseEnv,
      ARCHIVE_MODE: 'private',
    });
    expect(privateRes.status).toBe(200);
    const privateHtml = await privateRes.text();
    expect(privateHtml).not.toContain('PodcastSeries');
    expect(privateHtml).not.toContain('Arthur Alder Biography');
    expect(executedSql.filter((sql) => sql.includes('FROM entities'))).toHaveLength(0);
  });
});
