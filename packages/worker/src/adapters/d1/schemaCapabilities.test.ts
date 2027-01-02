import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  asBatchId,
  asRevisionId,
  asSha256Hex,
  type KinloomSiteConfig,
  type RevisionAuthor,
} from '@kinloom/core';
import {
  FixedClock,
  InMemoryIncrementalBundleCache,
  KinloomHttpError,
  WikiWriteService,
} from '@kinloom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createMiniflareWorker } from '../../testing/createMiniflareWorker.js';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import { createD1ArchiveRepository } from '../d1Repository.js';
import { D1AccessAndTalkStore } from './accessAndTalkStore.js';
import { D1AtomicMutationStore } from './atomicMutationStore.js';
import {
  CORE_BOOTSTRAP_STATEMENTS,
  ensureD1SchemaBootstrapped,
  ensureMagicLinksNextPathColumn,
  ensureRevisionsChangesetColumns,
} from './autoBootstrap.js';
import { D1EntityReadStore } from './entityReadStore.js';
import {
  D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS,
  getD1SchemaCapability,
  setD1SchemaCapability,
} from './schemaCapabilities.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(THIS_DIR, '..', '..', '..', 'migrations');

const INITIAL_SQL = fs.readFileSync(path.join(MIGRATIONS_DIR, '0001_initial.sql'), 'utf8');
const STEWARD_REVIEWS_SQL = fs.readFileSync(path.join(MIGRATIONS_DIR, '0007_steward_reviews.sql'), 'utf8');
const REVISION_BATCHES_SQL = fs.readFileSync(path.join(MIGRATIONS_DIR, '0011_revision_batches.sql'), 'utf8');
const MAGIC_LINK_NEXT_PATH_SQL = fs.readFileSync(
  path.join(MIGRATIONS_DIR, '0012_magic_link_next_path.sql'),
  'utf8'
);
const MEDIA_URL_REFERENCES_SQL = fs.readFileSync(
  path.join(MIGRATIONS_DIR, '0015_media_url_references.sql'),
  'utf8'
);
const PERSON_PRIVACY_INDEX_SQL = fs.readFileSync(
  path.join(MIGRATIONS_DIR, '0024_person_privacy_and_revision_index.sql'),
  'utf8'
);

async function execMigrationSql(db: D1Database, sql: string): Promise<void> {
  const withoutComments = sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
  const statements = withoutComments
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  for (const stmt of statements) {
    await db.prepare(stmt).run();
  }
}

const TEST_SITE_CONFIG: KinloomSiteConfig = {
  site: {
    title: 'Synthetic Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_SYNTHETIC',
    baseUrl: 'https://archive.example.com',
  },
  privacy: {
    livingCutoffYears: 110,
    referenceYear: 2026,
    privateModeShowsBirthYear: true,
    privateModeShowsBirthDate: false,
    stripLivingPortraits: true,
    stripLivingResidenceSpans: true,
    markGedcomLivingConfidential: true,
  },
} as unknown as KinloomSiteConfig;

const TEST_AUTHOR: RevisionAuthor = {
  author_id: 'steward@example.org',
  author_name: 'Sidney Jones',
  author_type: 'agent',
};

const VALID_PLACE = {
  id: 'plc_alder_01',
  slug: 'alder-valley',
  name: 'Alder Valley',
  full_name: 'Alder Valley, Example Region',
  place_type: 'town' as const,
  parent_id: null,
  lat: 40.1,
  lng: -88.2,
  has_primary_source: true,
};

function instrumentD1(db: D1Database): {
  db: D1Database;
  counts: { batch: number; all: number; first: number; run: number };
  resetCounts: () => void;
} {
  const counts = { batch: 0, all: 0, first: 0, run: 0 };
  const stmtMap = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const trackedWrap = (stmt: D1PreparedStatement): D1PreparedStatement => {
    const wrapped: D1PreparedStatement = {
      bind(...values: unknown[]) {
        return trackedWrap(stmt.bind(...values));
      },
      async first<T = Record<string, unknown>>(colName?: string) {
        counts.first += 1;
        return colName !== undefined ? stmt.first<T>(colName) : stmt.first<T>();
      },
      async all<T = Record<string, unknown>>() {
        counts.all += 1;
        return stmt.all<T>();
      },
      async run() {
        counts.run += 1;
        return stmt.run();
      },
    };
    stmtMap.set(wrapped, stmt);
    return wrapped;
  };

  const proxyDb: D1Database = {
    prepare(query: string) {
      return trackedWrap(db.prepare(query));
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      counts.batch += 1;
      const rawStmts = statements.map((s) => stmtMap.get(s) ?? s);
      return db.batch<T>(rawStmts);
    },
    exec(query: string) {
      return db.exec(query);
    },
  };

  return {
    db: proxyDb,
    counts,
    resetCounts: () => {
      counts.batch = 0;
      counts.all = 0;
      counts.first = 0;
      counts.run = 0;
    },
  };
}

describe('D1 schema capability caching and batched duplicate checks', () => {
  const mf = createMiniflareWorker({
    d1Databases: {
      PRE_0011_COMMIT: 'cap-pre-0011-commit',
      PRE_0011_BATCH: 'cap-pre-0011-batch',
      MIGRATED_0011_BATCH: 'cap-migrated-0011-batch',
      PRE_0007_REVS: 'cap-pre-0007-revs',
      PRE_0012_MAGIC: 'cap-pre-0012-magic',
      HEAL_CHANGESET: 'cap-heal-changeset',
      HEAL_MAGIC: 'cap-heal-magic',
      TTL_RECOVERY: 'cap-ttl-recovery',
      PRE_0015_COMMIT: 'cap-pre-0015-commit',
      BULK_UPDATE_CHUNKS: 'cap-bulk-update-chunks',
    },
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('caches missing 0011 schema so the second commitAtomicMutations call executes 1 db.batch() with zero retries', async () => {
    const rawDb = (await mf.getD1Database('PRE_0011_COMMIT')) as unknown as D1Database;
    await execMigrationSql(rawDb, INITIAL_SQL);
    const { db, counts, resetCounts } = instrumentD1(rawDb);

    const readStore = new D1EntityReadStore(db);
    const mutationStore = new D1AtomicMutationStore(db, readStore);

    const op1 = {
      entity_type: 'place' as const,
      entity_id: 'plc_first',
      slug: 'first-place',
      action: 'create' as const,
      expected_parent_revision_id: null,
      summary: 'Create first place',
      has_primary_source: true,
      before_json: null,
      after_json: { ...VALID_PLACE, id: 'plc_first', slug: 'first-place' },
    };

    // First commit discovers missing 0011 schema via 1 retry (2 db.batch calls)
    resetCounts();
    const res1 = await mutationStore.commitAtomicMutations({
      batch_id: asBatchId('batch-legacy-1'),
      author: TEST_AUTHOR,
      nowIso: '2026-12-08T10:00:00.000Z',
      operations: [op1],
      batchMetadata: {
        batch_group_id: null,
        change_kind: 'addition',
        title: 'First legacy batch',
        notes: null,
        include_in_digest: true,
      },
    });
    expect(res1.kind).toBe('committed');
    expect(counts.batch).toBe(2);
    expect(getD1SchemaCapability(db, 'changesetSchema')).toBe(false);

    // Second commit uses cached capability: only 1 db.batch() call, zero retries
    resetCounts();
    const res2 = await mutationStore.commitAtomicMutations({
      batch_id: asBatchId('batch-legacy-2'),
      author: TEST_AUTHOR,
      nowIso: '2026-12-08T10:01:00.000Z',
      operations: [
        {
          ...op1,
          entity_id: 'plc_second',
          slug: 'second-place',
          after_json: { ...VALID_PLACE, id: 'plc_second', slug: 'second-place' },
        },
      ],
      batchMetadata: {
        batch_group_id: null,
        change_kind: 'addition',
        title: 'Second legacy batch',
        notes: null,
        include_in_digest: true,
      },
    });
    expect(res2.kind).toBe('committed');
    expect(counts.batch).toBe(1);
  });

  it('resolves batchIdExists inside prefetchWriteContext with zero standalone listRevisionBatchesByIds queries on both pre-0011 and 0011+ schemas', async () => {
    const clock = new FixedClock(new Date('2026-12-08T12:00:00.000Z'));

    // 1. Pre-0011 schema
    const rawPreDb = (await mf.getD1Database('PRE_0011_BATCH')) as unknown as D1Database;
    await execMigrationSql(rawPreDb, INITIAL_SQL);
    const pre = instrumentD1(rawPreDb);
    const preRepo = createD1ArchiveRepository(pre.db, { clock });
    const preListBatchesSpy = vi.spyOn(preRepo, 'listRevisionBatchesByIds');
    const preBundleCache = new InMemoryIncrementalBundleCache(TEST_SITE_CONFIG, clock);
    await preBundleCache.rebuildAndStore(await preRepo.loadActiveSnapshot());
    const preWrite = new WikiWriteService({
      repository: preRepo,
      bundleCache: preBundleCache,
      clock,
      siteConfig: TEST_SITE_CONFIG,
    });

    // Warm up schema capability on first batch
    await preWrite.submitBatch({
      author: TEST_AUTHOR,
      submission: {
        batch_id: 'pre-batch-1',
        author_type: 'agent',
        summary: 'addition: Warm pre-0011 batch',
        has_primary_source: true,
        patches: [
          {
            action: 'create',
            entity_type: 'place',
            entity_id: 'plc_pre_1',
            data: { ...VALID_PLACE, id: 'plc_pre_1', slug: 'pre-1' },
          },
        ],
      },
    });
    expect(preListBatchesSpy).not.toHaveBeenCalled();

    // Steady-state second batch on pre-0011: at most 2 db.batch() calls (prefetch + commit), 0 standalone queries
    pre.resetCounts();
    await preWrite.submitBatch({
      author: TEST_AUTHOR,
      submission: {
        batch_id: 'pre-batch-2',
        author_type: 'agent',
        summary: 'addition: Steady pre-0011 batch',
        has_primary_source: true,
        patches: [
          {
            action: 'create',
            entity_type: 'place',
            entity_id: 'plc_pre_2',
            data: { ...VALID_PLACE, id: 'plc_pre_2', slug: 'pre-2' },
          },
        ],
      },
    });
    expect(preListBatchesSpy).not.toHaveBeenCalled();
    expect(pre.counts.batch).toBe(2);
    expect(pre.counts.all).toBe(0);
    expect(pre.counts.first).toBe(0);

    // 2. Migrated 0011+ schema
    const rawMigDb = (await mf.getD1Database('MIGRATED_0011_BATCH')) as unknown as D1Database;
    await execMigrationSql(rawMigDb, INITIAL_SQL);
    await execMigrationSql(rawMigDb, STEWARD_REVIEWS_SQL);
    await execMigrationSql(rawMigDb, REVISION_BATCHES_SQL);
    const mig = instrumentD1(rawMigDb);
    const migRepo = createD1ArchiveRepository(mig.db, { clock });
    const migListBatchesSpy = vi.spyOn(migRepo, 'listRevisionBatchesByIds');
    const migBundleCache = new InMemoryIncrementalBundleCache(TEST_SITE_CONFIG, clock);
    await migBundleCache.rebuildAndStore(await migRepo.loadActiveSnapshot());
    const migWrite = new WikiWriteService({
      repository: migRepo,
      bundleCache: migBundleCache,
      clock,
      siteConfig: TEST_SITE_CONFIG,
    });

    mig.resetCounts();
    const created = await migWrite.submitBatch({
      author: TEST_AUTHOR,
      submission: {
        batch_id: 'mig-batch-1',
        author_type: 'agent',
        summary: 'addition: Initial migrated batch',
        has_primary_source: true,
        patches: [
          {
            action: 'create',
            entity_type: 'place',
            entity_id: 'plc_mig_1',
            data: { ...VALID_PLACE, id: 'plc_mig_1', slug: 'mig-1' },
          },
        ],
      },
    });
    expect(migListBatchesSpy).not.toHaveBeenCalled();
    expect(mig.counts.batch).toBe(2);
    expect(mig.counts.all).toBe(0);
    expect(mig.counts.first).toBe(0);

    // 3. Retrying previously committed batch_id with identical create patch returns 409 DUPLICATE_BATCH_ID, never OPTIMISTIC_CONFLICT
    await expect(
      migWrite.submitBatch({
        author: TEST_AUTHOR,
        submission: {
          batch_id: 'mig-batch-1',
          author_type: 'agent',
          summary: 'addition: Retry identical create',
          has_primary_source: true,
          patches: [
            {
              action: 'create',
              entity_type: 'place',
              entity_id: 'plc_mig_1',
              data: { ...VALID_PLACE, id: 'plc_mig_1', slug: 'mig-1' },
            },
          ],
        },
      })
    ).rejects.toMatchObject({
      status: 409,
      code: 'DUPLICATE_BATCH_ID',
    });

    // Update plc_mig_1 in a new batch, then retry mig-batch-1 with a stale update expected_parent_revision_id
    await migWrite.submitBatch({
      author: TEST_AUTHOR,
      submission: {
        batch_id: 'mig-batch-2',
        author_type: 'agent',
        summary: 'fix: Advance revision',
        has_primary_source: true,
        patches: [
          {
            action: 'update',
            entity_type: 'place',
            entity_id: 'plc_mig_1',
            parent_revision_id: created.head_revision_id,
            merge: true,
            data: { name: 'Alder Valley Updated' },
          },
        ],
      },
    });

    let duplicateErr: unknown;
    try {
      await migWrite.submitBatch({
        author: TEST_AUTHOR,
        submission: {
          batch_id: 'mig-batch-1',
          author_type: 'agent',
          summary: 'fix: Retry with stale update',
          has_primary_source: true,
          patches: [
            {
              action: 'update',
              entity_type: 'place',
              entity_id: 'plc_mig_1',
              parent_revision_id: created.head_revision_id,
              merge: true,
              data: { name: 'Stale Name' },
            },
          ],
        },
      });
    } catch (error) {
      duplicateErr = error;
    }
    expect(duplicateErr).toBeInstanceOf(KinloomHttpError);
    expect((duplicateErr as KinloomHttpError).status).toBe(409);
    expect((duplicateErr as KinloomHttpError).code).toBe('DUPLICATE_BATCH_ID');
    expect(migListBatchesSpy).not.toHaveBeenCalled();
  });

  it('caches pre-0007 and pre-0011 schema flags so subsequent listRevisions and getRevisionById calls execute 1 D1 query instead of 3', async () => {
    const rawDb = (await mf.getD1Database('PRE_0007_REVS')) as unknown as D1Database;
    await execMigrationSql(rawDb, INITIAL_SQL);
    await rawDb
      .prepare(
        `INSERT INTO revisions (
          entity_type, entity_id, parent_revision_id, action, author_id, author_name,
          author_type, summary, has_primary_source, before_json, after_json, created_at
        ) VALUES ('place', 'plc_legacy', NULL, 'create', 'steward@example.org', 'Sidney Jones', 'human', 'Seed', 1, NULL, '{}', '2026-12-08T10:00:00Z')`
      )
      .run();

    const { db, counts, resetCounts } = instrumentD1(rawDb);
    const store = new D1EntityReadStore(db);

    // First listRevisions probes and falls back across 3 attempts
    resetCounts();
    const firstList = await store.listRevisions({ limit: 10 });
    expect(firstList.items).toHaveLength(1);
    expect(counts.all).toBe(3);
    expect(getD1SchemaCapability(db, 'stewardReviews')).toBe(false);
    expect(getD1SchemaCapability(db, 'changesetSchema')).toBe(false);

    // Second listRevisions executes 1 D1 query directly
    resetCounts();
    const secondList = await store.listRevisions({ limit: 10 });
    expect(secondList.items).toHaveLength(1);
    expect(counts.all).toBe(1);

    // getRevisionById also executes 1 D1 query directly
    resetCounts();
    const rev = await store.getRevisionById(asRevisionId(1));
    expect(rev?.revision_id).toBe(1);
    expect(counts.first).toBe(1);
  });

  it('executes multi-chunk listRevisionBatchesByIds lookups in a single db.batch() call rather than sequential awaits', async () => {
    let batchCalls = 0;
    let maxStatementsInBatch = 0;
    let sequentialAllCalls = 0;

    const mockDb: D1Database = {
      prepare(sql: string) {
        let boundArgs: unknown[] = [];
        const stmt = {
          _sql: sql,
          _args: boundArgs,
          bind(...args: unknown[]) {
            boundArgs = args;
            return {
              ...stmt,
              _args: args,
            };
          },
          async first() {
            return null;
          },
          async all() {
            sequentialAllCalls += 1;
            return { results: [] };
          },
          async run() {
            return { success: true, meta: { duration: 0, changes: 0, last_row_id: 0 } };
          },
        };
        return stmt as unknown as D1PreparedStatement;
      },
      async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]) {
        batchCalls += 1;
        maxStatementsInBatch = Math.max(maxStatementsInBatch, statements.length);
        return statements.map((stmt, idx) => {
          const bound = (stmt as unknown as { _args: unknown[] })._args[0];
          const ids = typeof bound === 'string' ? (JSON.parse(bound) as string[]) : [];
          const firstId = ids[0];
          return {
            success: true,
            meta: { duration: 0, changes: 0, last_row_id: 0 },
            results: (firstId
              ? [
                  {
                    batch_id: firstId,
                    batch_group_id: null,
                    change_kind: 'addition',
                    title: `Chunk ${idx}`,
                    notes: null,
                    include_in_digest: 1,
                    revision_count: 1,
                    author_id: 'steward@example.org',
                    author_name: 'Sidney Jones',
                    author_type: 'agent',
                    reverted_at: null,
                    updated_at: null,
                    updated_by: null,
                    created_at: '2026-12-08T10:00:00Z',
                  },
                ]
              : []) as T[],
          };
        });
      },
      async exec() {
        return { count: 0, duration: 0 };
      },
    };

    const store = new D1EntityReadStore(mockDb);
    // Generate enough batch IDs (> 900 KB JSON) to force at least 2 json_each chunks.
    const longBatchIds = Array.from(
      { length: 1200 },
      (_, i) => `batch_${String(i).padStart(4, '0')}_${'x'.repeat(850)}`
    );
    const found = await store.listRevisionBatchesByIds(longBatchIds);

    expect(batchCalls).toBe(1);
    expect(maxStatementsInBatch).toBeGreaterThanOrEqual(2);
    expect(sequentialAllCalls).toBe(0);
    expect(found.size).toBe(maxStatementsInBatch);
  });

  it('caches pre-0012 magic_links capability so subsequent insertMagicLink, getMagicLink, and consumeMagicLink execute 1 query instead of 2', async () => {
    const rawDb = (await mf.getD1Database('PRE_0012_MAGIC')) as unknown as D1Database;
    await rawDb
      .prepare(
        `CREATE TABLE magic_links (
          token_hash TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          invite_token TEXT,
          expires_at TEXT NOT NULL,
          used_at TEXT
        )`
      )
      .run();

    const { db, counts, resetCounts } = instrumentD1(rawDb);
    const store = new D1AccessAndTalkStore(db);

    const token1 = asSha256Hex('1'.repeat(64));
    const token2 = asSha256Hex('2'.repeat(64));

    // First insertMagicLink triggers 1 fallback retry (2 run calls)
    resetCounts();
    await store.insertMagicLink({
      token_hash: token1,
      email: 'alex@example.com',
      invite_token: null,
      next_path: '/changes',
      expires_at: '2026-12-09T00:00:00.000Z',
      used_at: null,
    });
    expect(counts.run).toBe(2);
    expect(getD1SchemaCapability(db, 'magicLinksNextPath')).toBe(false);

    // Second insertMagicLink executes 1 run directly
    resetCounts();
    await store.insertMagicLink({
      token_hash: token2,
      email: 'alex@example.com',
      invite_token: null,
      next_path: '/changes',
      expires_at: '2026-12-09T00:00:00.000Z',
      used_at: null,
    });
    expect(counts.run).toBe(1);

    // getMagicLink executes 1 first query directly
    resetCounts();
    const loaded = await store.getMagicLink(token2);
    expect(loaded?.email).toBe('alex@example.com');
    expect(loaded?.next_path).toBeNull();
    expect(counts.first).toBe(1);

    // consumeMagicLink executes 1 first query directly
    resetCounts();
    const consumed = await store.consumeMagicLink(token2, '2026-12-08T12:00:00.000Z');
    expect(consumed?.used_at).toBe('2026-12-08T12:00:00.000Z');
    expect(counts.first).toBe(1);
  });

  it('updates cached capabilities immediately when ensureRevisionsChangesetColumns or ensureMagicLinksNextPathColumn heals a database', async () => {
    // 1. Heal pre-0011 revisions table + revision_batches via ensureD1SchemaBootstrapped / ensureRevisionsChangesetColumns
    const rawRevDb = (await mf.getD1Database('HEAL_CHANGESET')) as unknown as D1Database;
    await execMigrationSql(rawRevDb, INITIAL_SQL);
    await execMigrationSql(rawRevDb, STEWARD_REVIEWS_SQL);

    const readStore = new D1EntityReadStore(rawRevDb);
    // Warm negative cache
    await readStore.listRevisions({ limit: 5 });
    expect(getD1SchemaCapability(rawRevDb, 'changesetSchema')).toBe(false);

    // Heal columns (and bootstrap revision_batches)
    const healedCols = await ensureRevisionsChangesetColumns(rawRevDb);
    expect(healedCols).toBe(true);
    expect(getD1SchemaCapability(rawRevDb, 'changesetSchema')).toBe(true);

    await ensureD1SchemaBootstrapped(rawRevDb);
    const mutationStore = new D1AtomicMutationStore(rawRevDb, readStore);
    const commitRes = await mutationStore.commitAtomicMutations({
      batch_id: asBatchId('healed-batch-1'),
      author: TEST_AUTHOR,
      nowIso: '2026-12-08T12:00:00.000Z',
      operations: [
        {
          entity_type: 'place',
          entity_id: 'plc_healed',
          slug: 'healed-place',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Healed insert',
          has_primary_source: true,
          before_json: null,
          after_json: { ...VALID_PLACE, id: 'plc_healed', slug: 'healed-place' },
        },
      ],
      batchMetadata: {
        batch_group_id: null,
        change_kind: 'story',
        title: 'Healed batch',
        notes: null,
        include_in_digest: true,
      },
    });
    expect(commitRes.kind).toBe('committed');
    const fetchedRevs = await readStore.listRevisions({ limit: 5 });
    expect(fetchedRevs.items[0]?.change_kind).toBe('story');

    // 2. Heal pre-0012 magic_links table via ensureMagicLinksNextPathColumn
    const rawMagicDb = (await mf.getD1Database('HEAL_MAGIC')) as unknown as D1Database;
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (sql.includes('CREATE TABLE IF NOT EXISTS magic_links')) {
        await rawMagicDb
          .prepare(
            `CREATE TABLE magic_links (
              token_hash TEXT PRIMARY KEY,
              email TEXT NOT NULL,
              invite_token TEXT,
              expires_at TEXT NOT NULL,
              used_at TEXT
            )`
          )
          .run();
      } else {
        await rawMagicDb.prepare(sql).run();
      }
    }

    const accessStore = new D1AccessAndTalkStore(rawMagicDb);
    const tokenLegacy = asSha256Hex('a'.repeat(64));
    await accessStore.insertMagicLink({
      token_hash: tokenLegacy,
      email: 'alex@example.com',
      invite_token: null,
      next_path: '/ignored-pre-0012',
      expires_at: '2026-12-09T00:00:00.000Z',
      used_at: null,
    });
    expect(getD1SchemaCapability(rawMagicDb, 'magicLinksNextPath')).toBe(false);

    // Heal magic_links.next_path -> cache flips to true immediately
    const healedMagic = await ensureMagicLinksNextPathColumn(rawMagicDb);
    expect(healedMagic).toBe(true);
    expect(getD1SchemaCapability(rawMagicDb, 'magicLinksNextPath')).toBe(true);

    const tokenModern = asSha256Hex('b'.repeat(64));
    await accessStore.insertMagicLink({
      token_hash: tokenModern,
      email: 'alex@example.com',
      invite_token: null,
      next_path: '/person/alder-1',
      expires_at: '2026-12-09T00:00:00.000Z',
      used_at: null,
    });
    const loadedModern = await accessStore.getMagicLink(tokenModern);
    expect(loadedModern?.next_path).toBe('/person/alder-1');
  });

  it('expires negative capability observations after the bounded TTL so in-place D1 migrations recover automatically while positive observations stay cached', async () => {
    const baseTimeMs = 1_796_780_000_000;
    const rawDb = (await mf.getD1Database('TTL_RECOVERY')) as unknown as D1Database;

    // 1. Unit-level TTL boundary checks on a separate D1 handle
    const ttlStubDb = {} as D1Database;
    setD1SchemaCapability(ttlStubDb, 'changesetSchema', false, baseTimeMs);
    expect(
      getD1SchemaCapability(
        ttlStubDb,
        'changesetSchema',
        baseTimeMs + D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS - 1
      )
    ).toBe(false);
    expect(
      getD1SchemaCapability(ttlStubDb, 'changesetSchema', baseTimeMs + D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS)
    ).toBeUndefined();

    setD1SchemaCapability(ttlStubDb, 'changesetSchema', true, baseTimeMs);
    expect(
      getD1SchemaCapability(
        ttlStubDb,
        'changesetSchema',
        baseTimeMs + D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS * 100
      )
    ).toBe(true);

    // 2. End-to-end in-place migration recovery on a single long-lived Miniflare D1 handle
    await execMigrationSql(rawDb, INITIAL_SQL);

    let currentNowMs = baseTimeMs;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => currentNowMs);
    try {
      const readStore = new D1EntityReadStore(rawDb);
      const mutationStore = new D1AtomicMutationStore(rawDb, readStore);
      const accessStore = new D1AccessAndTalkStore(rawDb);

      // Observe missing 0007, 0011, and 0012 migrations -> all three cache as false
      await readStore.listRevisions({ limit: 5 });
      const legacyToken = asSha256Hex('c'.repeat(64));
      await accessStore.insertMagicLink({
        token_hash: legacyToken,
        email: 'alex@example.com',
        invite_token: null,
        next_path: '/before-migration',
        expires_at: '2026-12-09T00:00:00.000Z',
        used_at: null,
      });

      expect(getD1SchemaCapability(rawDb, 'stewardReviews')).toBe(false);
      expect(getD1SchemaCapability(rawDb, 'changesetSchema')).toBe(false);
      expect(getD1SchemaCapability(rawDb, 'magicLinksNextPath')).toBe(false);

      // Apply migrations 0007, 0011, and 0012 in-place (simulating `wrangler d1 migrations apply` without Worker redeploy)
      await execMigrationSql(rawDb, STEWARD_REVIEWS_SQL);
      await execMigrationSql(rawDb, REVISION_BATCHES_SQL);
      await execMigrationSql(rawDb, MAGIC_LINK_NEXT_PATH_SQL);

      // Before TTL elapses, negative cache is still active
      currentNowMs = baseTimeMs + D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS - 1;
      expect(getD1SchemaCapability(rawDb, 'changesetSchema')).toBe(false);
      expect(getD1SchemaCapability(rawDb, 'stewardReviews')).toBe(false);
      expect(getD1SchemaCapability(rawDb, 'magicLinksNextPath')).toBe(false);

      // Once negative TTL elapses, negative entries expire and re-probe succeeds against migrated schema
      currentNowMs = baseTimeMs + D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS;
      expect(getD1SchemaCapability(rawDb, 'changesetSchema')).toBeUndefined();
      expect(getD1SchemaCapability(rawDb, 'stewardReviews')).toBeUndefined();
      expect(getD1SchemaCapability(rawDb, 'magicLinksNextPath')).toBeUndefined();

      const commitRes = await mutationStore.commitAtomicMutations({
        batch_id: asBatchId('post-migration-batch-1'),
        author: TEST_AUTHOR,
        nowIso: '2026-12-08T12:05:00.000Z',
        operations: [
          {
            entity_type: 'place',
            entity_id: 'plc_post_mig',
            slug: 'post-mig-place',
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Post-migration insert',
            has_primary_source: true,
            before_json: null,
            after_json: { ...VALID_PLACE, id: 'plc_post_mig', slug: 'post-mig-place' },
          },
        ],
        batchMetadata: {
          batch_group_id: null,
          change_kind: 'research',
          title: 'Post-migration batch',
          notes: null,
          include_in_digest: true,
        },
      });
      expect(commitRes.kind).toBe('committed');
      expect(getD1SchemaCapability(rawDb, 'changesetSchema')).toBe(true);

      // prefetchWriteContext now detects the duplicate batch_id from revision_batches
      const prefetch = await readStore.prefetchWriteContext(
        [{ entityType: 'place', entityId: 'plc_post_mig' }],
        { checkBatchId: asBatchId('post-migration-batch-1') }
      );
      expect(prefetch.batchIdExists).toBe(true);

      // listRevisions now returns change_kind and caches stewardReviews = true
      const revisions = await readStore.listRevisions({ limit: 5 });
      expect(revisions.items[0]?.change_kind).toBe('research');
      expect(getD1SchemaCapability(rawDb, 'stewardReviews')).toBe(true);

      // insertMagicLink / getMagicLink now persist next_path and cache magicLinksNextPath = true
      const modernToken = asSha256Hex('d'.repeat(64));
      await accessStore.insertMagicLink({
        token_hash: modernToken,
        email: 'alex@example.com',
        invite_token: null,
        next_path: '/after-migration',
        expires_at: '2026-12-09T00:00:00.000Z',
        used_at: null,
      });
      const loadedModern = await accessStore.getMagicLink(modernToken);
      expect(loadedModern?.next_path).toBe('/after-migration');
      expect(getD1SchemaCapability(rawDb, 'magicLinksNextPath')).toBe(true);

      // Positive observations remain cached indefinitely even long after TTL elapses
      currentNowMs += 3_600_000;
      expect(getD1SchemaCapability(rawDb, 'changesetSchema')).toBe(true);
      expect(getD1SchemaCapability(rawDb, 'stewardReviews')).toBe(true);
      expect(getD1SchemaCapability(rawDb, 'magicLinksNextPath')).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('caches pre-0015 mediaUrlReferencesTable as false for 30s to skip retries and picks up migration 0015 after TTL expiry without an isolate restart', async () => {
    const baseTimeMs = 1_796_790_000_000;
    const rawDb = (await mf.getD1Database('PRE_0015_COMMIT')) as unknown as D1Database;
    await execMigrationSql(rawDb, INITIAL_SQL);
    await execMigrationSql(rawDb, STEWARD_REVIEWS_SQL);
    await execMigrationSql(rawDb, REVISION_BATCHES_SQL);

    let currentNowMs = baseTimeMs;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => currentNowMs);
    try {
      const { db, counts, resetCounts } = instrumentD1(rawDb);
      const readStore = new D1EntityReadStore(db);
      const mutationStore = new D1AtomicMutationStore(db, readStore);

      const makePersonOp = (id: string, slug: string) => ({
        entity_type: 'person' as const,
        entity_id: id,
        slug,
        action: 'create' as const,
        expected_parent_revision_id: null,
        summary: `addition: Create ${id}`,
        has_primary_source: true,
        before_json: null,
        after_json: {
          id,
          slug,
          full_name: `Person ${id}`,
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'ancestor',
          branch: 'alder',
          birth_edtf: '1850',
          death_edtf: '1920',
          portrait_url: `/media/${id}.jpg`,
          has_primary_source: true,
        },
      });

      // First pre-0015 tracked commit discovers missing 0015 table via 1 retry (2 db.batch calls)
      resetCounts();
      const first = await mutationStore.commitAtomicMutations({
        batch_id: asBatchId('pre-0015-1'),
        author: TEST_AUTHOR,
        nowIso: '2026-12-08T13:00:00.000Z',
        operations: [makePersonOp('per_pre15_1', 'pre15-one')],
      });
      expect(first.kind).toBe('committed');
      expect(counts.batch).toBe(2);
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesTable')).toBe(false);
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesMetaSeeded')).toBeUndefined();

      // Second commit within 30s TTL executes 1 db.batch() directly with zero retries
      currentNowMs = baseTimeMs + D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS - 1;
      resetCounts();
      const second = await mutationStore.commitAtomicMutations({
        batch_id: asBatchId('pre-0015-2'),
        author: TEST_AUTHOR,
        nowIso: '2026-12-08T13:00:29.000Z',
        operations: [makePersonOp('per_pre15_2', 'pre15-two')],
      });
      expect(second.kind).toBe('committed');
      expect(counts.batch).toBe(1);

      // Apply migration 0015 + 0024 in-place and advance past TTL
      await execMigrationSql(rawDb, MEDIA_URL_REFERENCES_SQL);
      await execMigrationSql(rawDb, PERSON_PRIVACY_INDEX_SQL);
      currentNowMs = baseTimeMs + D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS;
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesTable')).toBeUndefined();

      // Next commit automatically detects migration 0015 without an isolate restart
      resetCounts();
      const third = await mutationStore.commitAtomicMutations({
        batch_id: asBatchId('post-0015-3'),
        author: TEST_AUTHOR,
        nowIso: '2026-12-08T13:01:00.000Z',
        operations: [makePersonOp('per_post15_3', 'post15-three')],
      });
      expect(third.kind).toBe('committed');
      expect(counts.batch).toBe(1);
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesTable')).toBe(true);
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesMetaSeeded')).toBe(true);
      expect(getD1SchemaCapability(db, 'mediaUrlReferences')).toBeUndefined();

      const indexedRow = await rawDb
        .prepare('SELECT media_url, entity_id FROM media_url_references WHERE media_url = ?')
        .bind('/media/per_post15_3.jpg')
        .first<{ media_url: string; entity_id: string }>();
      expect(indexedRow).toEqual({ media_url: '/media/per_post15_3.jpg', entity_id: 'per_post15_3' });
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('commits multi-chunk bulk update runs via last_insert_rowid() join and preserves atomic optimistic conflict rollbacks', async () => {
    const rawDb = (await mf.getD1Database('BULK_UPDATE_CHUNKS')) as unknown as D1Database;
    await execMigrationSql(rawDb, INITIAL_SQL);
    await execMigrationSql(rawDb, STEWARD_REVIEWS_SQL);
    await execMigrationSql(rawDb, REVISION_BATCHES_SQL);
    await execMigrationSql(rawDb, MEDIA_URL_REFERENCES_SQL);

    const readStore = new D1EntityReadStore(rawDb);
    const mutationStore = new D1AtomicMutationStore(rawDb, readStore);

    // Seed 4 places so we can trigger a multi-chunk (> 900 KB) bulk update across 2+ chunks
    const ids = ['plc_chunk_0', 'plc_chunk_1', 'plc_chunk_2', 'plc_chunk_3'];
    const createRes = await mutationStore.commitAtomicMutations({
      batch_id: asBatchId('chunk-seed-1'),
      author: TEST_AUTHOR,
      nowIso: '2026-12-08T14:00:00.000Z',
      operations: ids.map((id, idx) => ({
        entity_type: 'place' as const,
        entity_id: id,
        slug: `slug-v1-${idx}`,
        action: 'create' as const,
        expected_parent_revision_id: null,
        summary: 'addition: Seed places',
        has_primary_source: false,
        before_json: null,
        after_json: { ...VALID_PLACE, id, slug: `slug-v1-${idx}`, has_primary_source: false },
      })),
    });
    expect(createRes.kind).toBe('committed');
    if (createRes.kind !== 'committed') {
      return;
    }

    // Large note (~180 KB each, 4 * 180 KB * 3 max UTF-8 factor > 900 KB) forces multiple json_each chunks
    const largeNote = 'A'.repeat(180_000);
    const updateRes = await mutationStore.commitAtomicMutations({
      batch_id: asBatchId('chunk-update-2'),
      author: TEST_AUTHOR,
      nowIso: '2026-12-08T14:05:00.000Z',
      operations: ids.map((id, idx) => {
        const parentRev = asRevisionId(createRes.revisions[idx]!.revision_id);
        const { slug: _omittedSlug, ...placeWithoutSlug } = VALID_PLACE;
        return {
          entity_type: 'place' as const,
          entity_id: id,
          // Exercise both slug-update (even) and slug-preserve (odd) paths
          ...(idx % 2 === 0 ? { slug: `slug-v2-${idx}` } : {}),
          action: 'update' as const,
          expected_parent_revision_id: parentRev,
          summary: idx === 0 ? 'research: Updated place 0' : 'fix: Updated place',
          has_primary_source: idx % 2 === 0,
          before_json: { ...VALID_PLACE, id, slug: `slug-v1-${idx}` },
          after_json: {
            ...placeWithoutSlug,
            id,
            ...(idx % 2 === 0 ? { slug: `slug-v2-${idx}` } : {}),
            name: `Updated Place ${idx}`,
            notes: largeNote,
            has_primary_source: idx % 2 === 0,
          },
        };
      }),
    });
    expect(updateRes.kind).toBe('committed');
    if (updateRes.kind !== 'committed') {
      return;
    }

    for (const [idx, id] of ids.entries()) {
      const stored = await readStore.getEntity('place', id);
      expect(stored).not.toBeNull();
      if (!stored || 'edge' in stored) {
        continue;
      }
      expect(stored.current_revision_id).toBe(updateRes.revisions[idx]!.revision_id);
      expect(stored.has_primary_source).toBe(idx % 2 === 0);
      expect(stored.slug).toBe(idx % 2 === 0 ? `slug-v2-${idx}` : `slug-v1-${idx}`);
      expect(stored.data['name']).toBe(`Updated Place ${idx}`);
      expect(stored.updated_at).toBe('2026-12-08T14:05:00.000Z');
    }

    // Optimistic conflict on the 2nd op in a bulk update run must roll back the entire batch atomically
    const conflictRes = await mutationStore.commitAtomicMutations({
      batch_id: asBatchId('chunk-conflict-3'),
      author: TEST_AUTHOR,
      nowIso: '2026-12-08T14:10:00.000Z',
      operations: [
        {
          entity_type: 'place' as const,
          entity_id: ids[0]!,
          slug: 'should-rollback-0',
          action: 'update' as const,
          expected_parent_revision_id: asRevisionId(updateRes.revisions[0]!.revision_id),
          summary: 'fix: Conflict batch',
          has_primary_source: true,
          before_json: { ...VALID_PLACE, id: ids[0]! },
          after_json: { ...VALID_PLACE, id: ids[0]!, slug: 'should-rollback-0', name: 'Rolled Back' },
        },
        {
          entity_type: 'place' as const,
          entity_id: ids[1]!,
          action: 'update' as const,
          expected_parent_revision_id: asRevisionId(99999), // stale parent
          summary: 'fix: Conflict batch',
          has_primary_source: true,
          before_json: { ...VALID_PLACE, id: ids[1]! },
          after_json: { ...VALID_PLACE, id: ids[1]!, name: 'Stale Conflict' },
        },
      ],
    });
    expect(conflictRes.kind).toBe('conflict');

    // Verify first entity was NOT modified by the rolled-back batch
    const afterConflict = await readStore.getEntity('place', ids[0]!);
    expect(afterConflict && !('edge' in afterConflict) ? afterConflict.slug : null).toBe('slug-v2-0');
    expect(afterConflict && !('edge' in afterConflict) ? afterConflict.current_revision_id : null).toBe(
      updateRes.revisions[0]!.revision_id
    );
  });
});
