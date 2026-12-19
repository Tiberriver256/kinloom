import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type CallerPrincipal,
  type Clock,
  DiscussionThreadNotFoundError,
  parseKinloomConfig,
} from '@kinloom/core';
import { DiscussionService, splitPluginSqlStatements } from '@kinloom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { createMiniflareWorker } from '../../testing/createMiniflareWorker.js';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import { createD1ArchiveRepository } from '../d1Repository.js';
import { D1AccessAndTalkStore } from './accessAndTalkStore.js';
import { ensureD1SchemaBootstrapped } from './autoBootstrap.js';
import { D1DiscussionStore } from './discussionStore.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(THIS_DIR, '../../../migrations');

async function applyMigrationFile(db: D1Database, filename: string): Promise<void> {
  const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, filename), 'utf8');
  for (const stmt of splitPluginSqlStatements(sql)) {
    await db.prepare(stmt).run();
  }
}

async function applyMigrationsThrough(db: D1Database, maxPrefix: number): Promise<void> {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
  for (const file of files) {
    const num = Number.parseInt(file.slice(0, 4), 10);
    if (num <= maxPrefix) {
      await applyMigrationFile(db, file);
    }
  }
}

describe('D1 Migration 0017, D1DiscussionStore, and autoBootstrap (Miniflare SQLite)', () => {
  const mf = createMiniflareWorker({
    d1Databases: {
      UPGRADE_0017_DB: 'test-discussions-upgrade-0017',
      BOOTSTRAP_FRESH_DB: 'test-discussions-bootstrap-fresh',
      BOOTSTRAP_UPGRADE_DB: 'test-discussions-bootstrap-upgrade',
      BATCH_PERF_DB: 'test-discussions-batch-perf',
    },
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('migrates populated 0001..0016 database through 0017 preserving all rows and supports full D1DiscussionStore CRUD', async () => {
    const db = (await mf.getD1Database('UPGRADE_0017_DB')) as unknown as D1Database;
    await applyMigrationsThrough(db, 16);

    // Seed real rows across users, revisions, invites, magic_links, agent_tokens, onboarding, watchlists
    await db
      .prepare(
        `INSERT INTO users (email, display_name, role, added_by, added_at, last_login_at, calendar_token_nonce, podcast_token_nonce)
         VALUES ('steward@example.org', 'Alex Steward', 'admin', 'bootstrap', '2026-01-01T00:00:00Z', '2026-06-01T00:00:00Z', 3, 7)`
      )
      .run();
    await db
      .prepare(
        `INSERT INTO users (email, display_name, role, added_by, added_at, last_login_at, calendar_token_nonce, podcast_token_nonce)
         VALUES ('thomas@example.com', 'Thomas Alder', 'editor', 'steward@example.org', '2026-01-02T00:00:00Z', NULL, 2, 4)`
      )
      .run();
    await db
      .prepare(
        `INSERT INTO revisions (entity_type, entity_id, parent_revision_id, action, author_id, author_name, author_type, summary, has_primary_source, before_json, after_json, created_at)
         VALUES ('person', 'per_arthur', NULL, 'create', 'steward@example.org', 'Alex Steward', 'human', 'Initial seed', 1, NULL, '{"id":"per_arthur"}', '2026-06-01T00:00:00Z')`
      )
      .run();
    await db
      .prepare(
        `INSERT INTO invites (token, label, created_by, created_at, uses)
         VALUES ('inv_seed_1', 'Alder Family', 'steward@example.org', '2026-01-01T00:00:00Z', 2)`
      )
      .run();
    await db
      .prepare(
        `INSERT INTO magic_links (token_hash, email, invite_token, next_path, expires_at, used_at)
         VALUES ('hash_seed_1', 'thomas@example.com', 'inv_seed_1', '/person/arthur-alder', '2026-06-01T01:00:00Z', NULL)`
      )
      .run();
    await db
      .prepare(
        `INSERT INTO agent_tokens (token_id, token_hash, label, scope, created_by, created_at)
         VALUES ('tok_1', 'tok_hash_1', 'Research Agent', 'write_batch', 'steward@example.org', '2026-01-01T00:00:00Z')`
      )
      .run();
    await db
      .prepare(
        `INSERT INTO user_onboarding_state (email, updated_at)
         VALUES ('steward@example.org', '2026-06-01T00:00:00Z')`
      )
      .run();
    await db
      .prepare(
        `INSERT INTO watchlists (email, entity_type, entity_id, created_at)
         VALUES ('thomas@example.com', 'person', 'per_arthur', '2026-06-01T00:00:00Z')`
      )
      .run();

    // Before 0017: role = 'viewer' is rejected by CHECK constraint
    await expect(
      db
        .prepare(
          `INSERT INTO users (email, display_name, role, added_by, added_at)
           VALUES ('clara@example.com', 'Clara Alder', 'viewer', 'steward@example.org', '2026-06-02T00:00:00Z')`
        )
        .run()
    ).rejects.toThrow(/CHECK constraint failed/i);

    // Apply 0017_discussion_threads_and_viewer_role.sql
    await applyMigrationFile(db, '0017_discussion_threads_and_viewer_role.sql');

    // Verify all pre-existing rows survived intact with exact column values and default research_email_opt_out = 0
    const accessStore = new D1AccessAndTalkStore(db);
    const steward = await accessStore.getUser('steward@example.org');
    expect(steward).toMatchObject({
      email: 'steward@example.org',
      display_name: 'Alex Steward',
      role: 'admin',
      calendar_token_nonce: 3,
      podcast_token_nonce: 7,
      research_email_opt_out: false,
    });
    const editor = await accessStore.getUser('thomas@example.com');
    expect(editor).toMatchObject({
      email: 'thomas@example.com',
      role: 'editor',
      calendar_token_nonce: 2,
      podcast_token_nonce: 4,
      research_email_opt_out: false,
    });

    // Verify related tables survived intact
    expect((await db.prepare('SELECT COUNT(*) AS cnt FROM revisions').first<{ cnt: number }>())?.cnt).toBe(1);
    expect((await db.prepare('SELECT COUNT(*) AS cnt FROM invites').first<{ cnt: number }>())?.cnt).toBe(1);
    expect((await db.prepare('SELECT COUNT(*) AS cnt FROM magic_links').first<{ cnt: number }>())?.cnt).toBe(
      1
    );
    expect((await db.prepare('SELECT COUNT(*) AS cnt FROM agent_tokens').first<{ cnt: number }>())?.cnt).toBe(
      1
    );
    expect(
      (await db.prepare('SELECT COUNT(*) AS cnt FROM user_onboarding_state').first<{ cnt: number }>())?.cnt
    ).toBe(1);
    expect((await db.prepare('SELECT COUNT(*) AS cnt FROM watchlists').first<{ cnt: number }>())?.cnt).toBe(
      1
    );

    // Viewer role insert and research_email_opt_out toggle now succeed
    const viewer = await accessStore.upsertUser({
      email: 'clara@example.com',
      display_name: 'Clara Alder',
      role: 'viewer',
      added_by: 'steward@example.org',
      added_at: '2026-06-02T00:00:00Z',
      last_login_at: null,
    });
    expect(viewer.role).toBe('viewer');

    expect(await accessStore.setUserResearchEmailOptOut('clara@example.com', true)).toBe(true);
    expect((await accessStore.getUser('clara@example.com'))?.research_email_opt_out).toBe(true);
    expect(await accessStore.setUserResearchEmailOptOut('clara@example.com', false)).toBe(true);
    expect((await accessStore.getUser('clara@example.com'))?.research_email_opt_out).toBe(false);
    expect(await accessStore.setUserResearchEmailOptOut('absent@example.com', true)).toBe(false);

    // Verify all 3 partial hot-path indexes exist
    const indexes = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_discussion_%'")
      .all<{ name: string }>();
    expect(indexes.results.map((r) => r.name).sort()).toEqual([
      'idx_discussion_comments_thread',
      'idx_discussion_threads_entity',
      'idx_discussion_threads_research_queue',
    ]);

    // Full D1DiscussionStore CRUD end-to-end
    const discussionStore = new D1DiscussionStore(db);
    const created = await discussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_d1_1',
      entity_type: 'person',
      entity_id: 'per_arthur',
      revision_id: 1,
      anchor: {
        kind: 'text_quote',
        field: 'biography',
        exact: 'born in 1884',
        prefix: 'Arthur was ',
        suffix: ' in Oregon',
        revision_id: 1,
      },
      thread_kind: 'research_request',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: true,
      created_at: '2026-06-15T12:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_d1_1',
        thread_id: 'thr_d1_1',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Can we check the 1900 census?',
        is_resolution: false,
        created_at: '2026-06-15T12:00:00.000Z',
      },
    });
    expect(created.comments).toHaveLength(1);

    const reply = await discussionStore.insertComment({
      comment_id: 'cmt_d1_2',
      thread_id: 'thr_d1_1',
      author_id: 'thomas@example.com',
      author_key: 'usr_fedcba9876543210fedcba98',
      author_name: 'Thomas Alder',
      author_role: 'editor',
      body_md: 'Pulling census roll now.',
      is_resolution: false,
      created_at: '2026-06-15T12:05:00.000Z',
    });
    expect(reply.comment_id).toBe('cmt_d1_2');

    const listed = await discussionStore.listThreadsForEntity('person', 'per_arthur');
    expect(listed).toHaveLength(1);
    expect(listed[0]!.comments).toHaveLength(2);

    // Researcher queue list + claim + complete + idempotent completion email marker
    const openQueue = await discussionStore.listResearchRequests('open');
    expect(openQueue).toHaveLength(1);
    expect(openQueue[0]!.thread_id).toBe('thr_d1_1');

    const claimed = await discussionStore.claimResearchRequest({
      thread_id: 'thr_d1_1',
      claimed_by_email: 'thomas@example.com',
      claimed_by_name: 'Thomas Alder',
      updated_at: '2026-06-15T12:06:00.000Z',
    });
    expect(claimed?.status).toBe('in_progress');
    expect(claimed?.claimed_by_name).toBe('Thomas Alder');

    // Second claim while in_progress returns null
    expect(
      await discussionStore.claimResearchRequest({
        thread_id: 'thr_d1_1',
        claimed_by_email: 'steward@example.org',
        claimed_by_name: 'Alex Steward',
        updated_at: '2026-06-15T12:07:00.000Z',
      })
    ).toBeNull();

    const completed = await discussionStore.completeResearchRequest({
      thread_id: 'thr_d1_1',
      resolution_summary: 'Verified in 1900 Census Sheet 4B.',
      linked_sources: [{ id: 'src_1900', title: '1900 Federal Census', kind: 'source' }],
      resolution_comment: {
        comment_id: 'cmt_d1_res',
        thread_id: 'thr_d1_1',
        author_id: 'thomas@example.com',
        author_key: 'usr_fedcba9876543210fedcba98',
        author_name: 'Thomas Alder',
        author_role: 'editor',
        body_md: 'Verified in 1900 Census Sheet 4B.',
        is_resolution: true,
        created_at: '2026-06-15T12:10:00.000Z',
      },
      completed_at: '2026-06-15T12:10:00.000Z',
    });
    expect(completed?.status).toBe('answered');
    expect(completed?.linked_sources).toEqual([
      { id: 'src_1900', title: '1900 Federal Census', kind: 'source' },
    ]);
    expect(completed?.comments.some((c) => c.is_resolution)).toBe(true);

    // Record completion email sent once, second call returns false (idempotent)
    expect(
      await discussionStore.claimCompletionEmailDispatch({
        thread_id: 'thr_d1_1',
        claim_token: 'sending:tok_1',
      })
    ).toBe(true);
    expect(
      await discussionStore.claimCompletionEmailDispatch({
        thread_id: 'thr_d1_1',
        claim_token: 'sending:tok_2',
      })
    ).toBe(false);
    expect(
      await discussionStore.releaseCompletionEmailClaim({
        thread_id: 'thr_d1_1',
        claim_token: 'sending:wrong',
      })
    ).toBe(false);
    expect(
      await discussionStore.releaseCompletionEmailClaim({
        thread_id: 'thr_d1_1',
        claim_token: 'sending:tok_1',
      })
    ).toBe(true);
    expect(
      await discussionStore.claimCompletionEmailDispatch({
        thread_id: 'thr_d1_1',
        claim_token: 'sending:tok_3',
      })
    ).toBe(true);
    expect(
      await discussionStore.recordCompletionEmailSent({
        thread_id: 'thr_d1_1',
        sent_at: '2026-06-15T12:10:01.000Z',
        email_id: 're_email_123',
      })
    ).toBe(true);
    expect(
      await discussionStore.claimCompletionEmailDispatch({
        thread_id: 'thr_d1_1',
        claim_token: 'sending:tok_4',
      })
    ).toBe(false);
    expect(
      await discussionStore.recordCompletionEmailSent({
        thread_id: 'thr_d1_1',
        sent_at: '2026-06-15T12:10:02.000Z',
        email_id: 're_email_456',
      })
    ).toBe(false);

    // Atomic completeResearchRequest on already-answered thread returns null AND inserts 0 duplicate resolution comments
    const beforeDupCount =
      (
        await db
          .prepare('SELECT COUNT(*) AS cnt FROM discussion_comments WHERE thread_id = ?')
          .bind('thr_d1_1')
          .first<{ cnt: number }>()
      )?.cnt ?? 0;
    expect(
      await discussionStore.completeResearchRequest({
        thread_id: 'thr_d1_1',
        resolution_summary: 'Duplicate completion attempt',
        linked_sources: [],
        resolution_comment: {
          comment_id: 'cmt_d1_res_dup',
          thread_id: 'thr_d1_1',
          author_id: 'thomas@example.com',
          author_key: 'usr_fedcba9876543210fedcba98',
          author_name: 'Thomas Alder',
          author_role: 'editor',
          body_md: 'Duplicate completion attempt',
          is_resolution: true,
          created_at: '2026-06-15T12:11:00.000Z',
        },
        completed_at: '2026-06-15T12:11:00.000Z',
      })
    ).toBeNull();
    const afterDupCount =
      (
        await db
          .prepare('SELECT COUNT(*) AS cnt FROM discussion_comments WHERE thread_id = ?')
          .bind('thr_d1_1')
          .first<{ cnt: number }>()
      )?.cnt ?? 0;
    expect(afterDupCount).toBe(beforeDupCount);

    // countRecentCommentsByAuthor counts comments after cutoff and ignores older ones
    expect(
      await discussionStore.countRecentCommentsByAuthor('thomas@example.com', '2026-06-15T12:00:00.000Z')
    ).toBe(2);
    expect(
      await discussionStore.countRecentCommentsByAuthor('thomas@example.com', '2026-06-15T12:06:00.000Z')
    ).toBe(1);

    // Soft-delete comment: deleting one keeps thread alive; deleting sole comment on a new thread soft-deletes parent thread
    const delOne = await discussionStore.softDeleteComment('cmt_d1_2', '2026-06-15T12:15:00.000Z');
    expect(delOne).toEqual({ deleted: true, threadDeleted: false });
    expect((await discussionStore.getThreadById('thr_d1_1'))?.comments).toHaveLength(2);

    await discussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_d1_solo',
      entity_type: 'place',
      entity_id: 'plc_mill',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'comment',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      created_at: '2026-06-15T12:20:00.000Z',
      opening_comment: {
        comment_id: 'cmt_d1_solo',
        thread_id: 'thr_d1_solo',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Temporary note',
        is_resolution: false,
        created_at: '2026-06-15T12:20:00.000Z',
      },
    });
    const delSolo = await discussionStore.softDeleteComment('cmt_d1_solo', '2026-06-15T12:21:00.000Z');
    expect(delSolo).toEqual({ deleted: true, threadDeleted: true });
    expect(await discussionStore.getThreadById('thr_d1_solo')).toBeNull();

    // Atomic insertComment on soft-deleted thread throws DiscussionThreadNotFoundError and inserts 0 rows
    await expect(
      discussionStore.insertComment({
        comment_id: 'cmt_orphan_attempt',
        thread_id: 'thr_d1_solo',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Should never persist on deleted thread',
        is_resolution: false,
        created_at: '2026-06-15T12:22:00.000Z',
      })
    ).rejects.toBeInstanceOf(DiscussionThreadNotFoundError);
    expect(await discussionStore.getCommentById('cmt_orphan_attempt')).toBeNull();
  });

  it('provisions viewer role and discussion tables via autoBootstrap on both fresh and pre-0017 databases', async () => {
    // 1. Fresh empty DB
    const freshDb = (await mf.getD1Database('BOOTSTRAP_FRESH_DB')) as unknown as D1Database;
    const freshBoot = await ensureD1SchemaBootstrapped(freshDb);
    expect(freshBoot.bootstrapped).toBe(true);

    const freshAccess = new D1AccessAndTalkStore(freshDb);
    const freshViewer = await freshAccess.upsertUser({
      email: 'clara@example.com',
      display_name: 'Clara Alder',
      role: 'viewer',
      added_by: 'bootstrap',
      added_at: '2026-06-01T00:00:00Z',
      last_login_at: null,
    });
    expect(freshViewer.role).toBe('viewer');
    expect(await freshAccess.setUserResearchEmailOptOut('clara@example.com', true)).toBe(true);
    expect((await freshAccess.getUser('clara@example.com'))?.research_email_opt_out).toBe(true);

    const freshDiscussions = new D1DiscussionStore(freshDb);
    await freshDiscussions.createThreadWithOpeningComment({
      thread_id: 'thr_fresh_1',
      entity_type: 'person',
      entity_id: 'per_1',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'comment',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      created_at: '2026-06-15T12:00:00Z',
      opening_comment: {
        comment_id: 'cmt_fresh_1',
        thread_id: 'thr_fresh_1',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Fresh bootstrap discussion works',
        is_resolution: false,
        created_at: '2026-06-15T12:00:00Z',
      },
    });
    expect(await freshDiscussions.listThreadsForEntity('person', 'per_1')).toHaveLength(1);

    // 2. Upgraded pre-0017 DB with existing user rows
    const upgradeDb = (await mf.getD1Database('BOOTSTRAP_UPGRADE_DB')) as unknown as D1Database;
    await applyMigrationsThrough(upgradeDb, 16);
    await upgradeDb
      .prepare(
        `INSERT INTO users (email, display_name, role, added_by, added_at, calendar_token_nonce, podcast_token_nonce)
         VALUES ('steward@example.org', 'Alex Steward', 'admin', 'bootstrap', '2026-01-01T00:00:00Z', 5, 9)`
      )
      .run();

    const upgradeBoot = await ensureD1SchemaBootstrapped(upgradeDb);
    expect(upgradeBoot.bootstrapped).toBe(false);

    const upgradeAccess = new D1AccessAndTalkStore(upgradeDb);
    expect(await upgradeAccess.getUser('steward@example.org')).toMatchObject({
      email: 'steward@example.org',
      role: 'admin',
      calendar_token_nonce: 5,
      podcast_token_nonce: 9,
      research_email_opt_out: false,
    });
    const addedViewer = await upgradeAccess.upsertUser({
      email: 'viewer@example.com',
      display_name: 'Pat Viewer',
      role: 'viewer',
      added_by: 'steward@example.org',
      added_at: '2026-06-15T00:00:00Z',
      last_login_at: null,
    });
    expect(addedViewer.role).toBe('viewer');

    const upgradeDiscussions = new D1DiscussionStore(upgradeDb);
    expect(await upgradeDiscussions.listResearchRequests()).toEqual([]);
    expect(await upgradeDiscussions.listThreadsForEntity('person', 'per_missing')).toEqual([]);
    expect(await upgradeDiscussions.getThreadById('thr_missing')).toBeNull();
    expect(await upgradeDiscussions.getCommentById('cmt_missing')).toBeNull();
    expect(await upgradeDiscussions.softDeleteComment('cmt_missing', '2026-06-15T12:00:00Z')).toEqual({
      deleted: false,
      threadDeleted: false,
    });
    expect(
      await upgradeDiscussions.completeResearchRequest({
        thread_id: 'thr_missing',
        resolution_summary: 'missing',
        linked_sources: [],
        resolution_comment: {
          comment_id: 'cmt_x',
          thread_id: 'thr_missing',
          author_id: 'steward@example.org',
          author_key: 'usr_123456789012345678901234',
          author_name: 'Alex',
          author_role: 'admin',
          body_md: 'missing',
          is_resolution: true,
          created_at: '2026-06-15T12:00:00Z',
        },
        completed_at: '2026-06-15T12:00:00Z',
      })
    ).toBeNull();
    expect(
      await upgradeDiscussions.recordCompletionEmailSent({
        thread_id: 'thr_missing',
        sent_at: '2026-06-15T12:00:00Z',
        email_id: null,
      })
    ).toBe(false);
  });

  it('keeps D1 round-trips O(1) across 5, 25, and 100 threads in all access modes', async () => {
    const rawDb = (await mf.getD1Database('BATCH_PERF_DB')) as unknown as D1Database;
    await ensureD1SchemaBootstrapped(rawDb);

    let d1RoundTrips = 0;
    let maxBindParamCount = 0;
    const rawStmtMap = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
    const proxiedDb: D1Database = {
      prepare(query: string): D1PreparedStatement {
        const realStmt = rawDb.prepare(query);
        const wrap = (inner: D1PreparedStatement): D1PreparedStatement => {
          const wrapped: D1PreparedStatement = {
            bind(...values: unknown[]): D1PreparedStatement {
              if (values.length > maxBindParamCount) {
                maxBindParamCount = values.length;
              }
              return wrap(inner.bind(...values));
            },
            first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
              d1RoundTrips += 1;
              return colName !== undefined ? inner.first<T>(colName) : inner.first<T>();
            },
            run<T = Record<string, unknown>>() {
              d1RoundTrips += 1;
              return inner.run<T>();
            },
            all<T = Record<string, unknown>>() {
              d1RoundTrips += 1;
              return inner.all<T>();
            },
          };
          rawStmtMap.set(wrapped, inner);
          return wrapped;
        };
        return wrap(realStmt);
      },
      batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]) {
        d1RoundTrips += 1;
        const unwrapped = statements.map((s) => rawStmtMap.get(s) ?? s);
        return rawDb.batch<T>(unwrapped);
      },
      exec(query: string) {
        d1RoundTrips += 1;
        return rawDb.exec(query);
      },
    };

    const clock: Clock = {
      now: () => new Date('2026-06-15T12:00:00.000Z'),
      nowIso: () => '2026-06-15T12:00:00.000Z',
      currentYear: () => 2026,
    };
    const stripConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        description: 'Synthetic benchmark archive.',
      },
      brand: { canonicalUrl: 'https://archive.example.com' },
      privacy: { livingCutoffYears: 110, stripLivingPortraits: true, referenceYear: 2026 },
    });
    const noStripConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: stripConfig.site,
      brand: stripConfig.brand,
      privacy: { livingCutoffYears: 110, stripLivingPortraits: false, referenceYear: 2026 },
    });

    // Seed entities directly into D1
    const insertEntity = async (
      entityType: string,
      entityId: string,
      slug: string | null,
      data: Record<string, unknown>,
      revId: number
    ) => {
      await rawDb
        .prepare(
          `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, NULL, '2026-06-01T00:00:00Z')`
        )
        .bind(entityType, entityId, slug, JSON.stringify(data), revId)
        .run();
    };

    await insertEntity(
      'person',
      'per_deceased',
      'arthur-alder',
      {
        id: 'per_deceased',
        slug: 'arthur-alder',
        full_name: 'Arthur Alder',
        given_name: 'Arthur',
        surname: 'Alder',
        is_living: false,
        birth_edtf: '1884',
        death_edtf: '1958',
      },
      1
    );
    await insertEntity(
      'person',
      'per_living',
      'maya-alder',
      {
        id: 'per_living',
        slug: 'maya-alder',
        full_name: 'Maya Alder',
        given_name: 'Maya',
        surname: 'Alder',
        is_living: true,
        birth_edtf: '1994',
        death_edtf: '',
      },
      2
    );
    await insertEntity(
      'place',
      'plc_mill',
      'cedar-creek-mill',
      {
        id: 'plc_mill',
        slug: 'cedar-creek-mill',
        name: 'Cedar Creek Mill',
        full_name: 'Cedar Creek Mill, OR',
        place_type: 'town',
        parent_id: null,
      },
      3
    );
    await insertEntity(
      'source',
      'src_census',
      null,
      { id: 'src_census', citation: '1910 Census', source_type: 'census' },
      4
    );
    for (let i = 0; i < 10; i += 1) {
      await insertEntity(
        'event',
        `evt_${i}`,
        null,
        {
          id: `evt_${i}`,
          title: `Event ${i}`,
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '1910',
          place_id: 'plc_mill',
          summary: `Summary ${i}`,
          participants: [{ person_id: 'per_deceased', role: 'subject' }],
        },
        10 + i
      );
      await insertEntity(
        'media',
        `med_${i}`,
        null,
        {
          id: `med_${i}`,
          kind: 'family_photo',
          person_ids: ['per_deceased'],
          event_id: `evt_${i}`,
          file: `/media/p_${i}.jpg`,
          caption: `Photo ${i}`,
        },
        30 + i
      );
    }

    const repository = createD1ArchiveRepository(proxiedDb, {
      privacyConfig: stripConfig.privacy,
      clock,
    });
    const discussionStore = new D1DiscussionStore(proxiedDb);
    const emailSender = {
      configured: false,
      async sendMagicLink() {},
      async sendEmail() {
        return { messageId: 'noop' };
      },
    };

    const publicService = new DiscussionService({
      repository,
      discussionStore,
      emailSender,
      clock,
      siteConfig: stripConfig,
      sessionSecret: 'd1-bench-secret-0123456789abcdef',
      mode: 'public',
    });
    const stripService = new DiscussionService({
      repository,
      discussionStore,
      emailSender,
      clock,
      siteConfig: stripConfig,
      sessionSecret: 'd1-bench-secret-0123456789abcdef',
      mode: 'private',
    });
    const noStripService = new DiscussionService({
      repository,
      discussionStore,
      emailSender,
      clock,
      siteConfig: noStripConfig,
      sessionSecret: 'd1-bench-secret-0123456789abcdef',
      mode: 'private',
    });

    const viewerPrincipal: CallerPrincipal = {
      kind: 'user',
      email: 'clara@example.com',
      display_name: 'Clara Alder',
      role: 'viewer',
    };

    const rawDiscussionStore = new D1DiscussionStore(rawDb);
    let seededCount = 0;
    const ensureThreadCount = async (target: number) => {
      for (let i = seededCount; i < target; i += 1) {
        const idx = i % 10;
        const threadId = `thr_perf_${String(i).padStart(3, '0')}`;
        const anchor =
          i % 2 === 0
            ? {
                kind: 'media_region' as const,
                media_id: `med_${idx}`,
                x: 0.1,
                y: 0.1,
                w: 0.2,
                h: 0.2,
                revision_id: 30 + idx,
              }
            : {
                kind: 'text_quote' as const,
                field: `timeline.evt_${idx}.summary`,
                exact: `Summary ${idx}`,
                prefix: '',
                suffix: '',
                revision_id: 10 + idx,
              };
        await rawDiscussionStore.createThreadWithOpeningComment({
          thread_id: threadId,
          entity_type: 'person',
          entity_id: 'per_deceased',
          revision_id: 1,
          anchor,
          thread_kind: 'research_request',
          author_id: 'clara@example.com',
          author_key: 'usr_0123456789abcdef01234567',
          author_name: 'Clara Alder',
          notify_on_complete: false,
          created_at: `2026-06-15T12:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
          opening_comment: {
            comment_id: `cmt_perf_${String(i).padStart(3, '0')}`,
            thread_id: threadId,
            author_id: 'clara@example.com',
            author_key: 'usr_0123456789abcdef01234567',
            author_name: 'Clara Alder',
            author_role: 'viewer',
            body_md: `Question ${i}`,
            is_resolution: false,
            created_at: '2026-06-15T12:00:00.000Z',
          },
        });
        await rawDiscussionStore.completeResearchRequest({
          thread_id: threadId,
          resolution_summary: `Done ${i}`,
          linked_sources: [
            { id: 'src_census', title: '1910 Census' },
            { id: `med_${idx}`, title: `Photo ${idx}`, kind: 'media' },
          ],
          resolution_comment: {
            comment_id: `cmt_res_perf_${String(i).padStart(3, '0')}`,
            thread_id: threadId,
            author_id: 'steward@example.org',
            author_key: 'usr_fedcba9876543210fedcba98',
            author_name: 'Alex Steward',
            author_role: 'admin',
            body_md: `Answered ${i}`,
            is_resolution: true,
            created_at: '2026-06-15T12:01:00.000Z',
          },
          completed_at: '2026-06-15T12:01:00.000Z',
        });
      }
      seededCount = target;
    };

    const roundTripsByMode: Record<string, number[]> = {
      public_anonymous: [],
      private_auth_strip_portraits: [],
      private_auth_no_strip: [],
    };

    for (const count of [5, 25, 100]) {
      await ensureThreadCount(count);

      for (const [modeName, svc, principal] of [
        ['public_anonymous', publicService, { kind: 'anonymous' } as CallerPrincipal],
        ['private_auth_strip_portraits', stripService, viewerPrincipal],
        ['private_auth_no_strip', noStripService, viewerPrincipal],
      ] as const) {
        d1RoundTrips = 0;
        const res = await svc.listEntityDiscussions({
          entityType: 'person',
          entityId: 'per_deceased',
          principal,
        });

        expect(res.threads).toHaveLength(count);
        roundTripsByMode[modeName]!.push(d1RoundTrips);
        // Bounded O(1) D1 round-trips (at most 9 even at 100 threads including comment chunking & narrative check)
        expect(d1RoundTrips).toBeLessThanOrEqual(9);
      }
    }

    // Round-trips must NOT scale linearly with thread count (5 -> 25 -> 100)
    for (const trips of Object.values(roundTripsByMode)) {
      expect(trips[1]! - trips[0]!).toBeLessThanOrEqual(1);
      expect(trips[2]! - trips[1]!).toBeLessThanOrEqual(1);
    }

    // Verify > 75 unique referenced entities, cross-entity living anchors, and linked narrative threads
    // in real Miniflare D1 stay strictly <= 75 bind parameters per statement.
    await insertEntity(
      'person',
      'per_living_d1',
      'living-relative-d1',
      {
        id: 'per_living_d1',
        slug: 'living-relative-d1',
        full_name: 'Sam Alder',
        given_name: 'Sam',
        surname: 'Alder',
        is_living: true,
        birth_edtf: '1995-03-01',
        death_edtf: '',
      },
      200
    );
    await insertEntity(
      'media',
      'med_living_d1',
      null,
      {
        id: 'med_living_d1',
        kind: 'family_photo',
        person_ids: ['per_living_d1'],
        file: '/media/living-d1.jpg',
        caption: 'Living portrait',
      },
      201
    );
    await insertEntity(
      'narrative',
      'nar_public_d1',
      'public-bio-d1',
      {
        id: 'nar_public_d1',
        title: 'Public Bio D1',
        subject_person_id: 'per_deceased',
        body_md: 'Deceased biography text.',
      },
      202
    );
    await insertEntity(
      'narrative',
      'nar_living_d1',
      'living-bio-d1',
      {
        id: 'nar_living_d1',
        title: 'Living Bio D1',
        subject_person_id: 'per_deceased',
        person_ids: ['per_living_d1'],
        body_md: 'Living-linked biography text.',
      },
      203
    );
    for (let i = 10; i < 90; i += 1) {
      await insertEntity(
        'event',
        `evt_${i}`,
        null,
        {
          id: `evt_${i}`,
          title: `Event ${i}`,
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: `${1880 + (i % 40)}-01-01`,
          place_id: 'plc_mill',
          summary: `Summary ${i}`,
          participants: [{ person_id: 'per_deceased', role: 'subject' }],
        },
        100 + i
      );
      await rawDiscussionStore.createThreadWithOpeningComment({
        thread_id: `thr_wide_${i}`,
        entity_type: 'person',
        entity_id: 'per_deceased',
        revision_id: 1,
        anchor: {
          kind: 'text_quote',
          field: `timeline.evt_${i}.summary`,
          exact: `Summary ${i}`,
          prefix: '',
          suffix: '',
          revision_id: 100 + i,
        },
        thread_kind: 'comment',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        notify_on_complete: false,
        created_at: `2026-06-15T13:${String(Math.floor((i - 10) / 60)).padStart(2, '0')}:${String((i - 10) % 60).padStart(2, '0')}.000Z`,
        opening_comment: {
          comment_id: `cmt_wide_${i}`,
          thread_id: `thr_wide_${i}`,
          author_id: 'clara@example.com',
          author_key: 'usr_0123456789abcdef01234567',
          author_name: 'Clara Alder',
          author_role: 'viewer',
          body_md: `Wide anchor ${i}`,
          is_resolution: false,
          created_at: '2026-06-15T13:00:00.000Z',
        },
      });
    }
    // Add one cross-entity living media thread and two linked narrative threads (1 public, 1 living-linked)
    await rawDiscussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_living_media_d1',
      entity_type: 'person',
      entity_id: 'per_deceased',
      revision_id: 1,
      anchor: {
        kind: 'media_region',
        media_id: 'med_living_d1',
        x: 0.1,
        y: 0.1,
        w: 0.2,
        h: 0.2,
        revision_id: 1,
      },
      thread_kind: 'comment',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      created_at: '2026-06-15T13:05:00.000Z',
      opening_comment: {
        comment_id: 'cmt_living_media_d1',
        thread_id: 'thr_living_media_d1',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Hidden living media thread',
        is_resolution: false,
        created_at: '2026-06-15T13:05:00.000Z',
      },
    });
    for (const [tid, narId] of [
      ['thr_nar_public_d1', 'nar_public_d1'],
      ['thr_nar_living_d1', 'nar_living_d1'],
    ] as const) {
      await rawDiscussionStore.createThreadWithOpeningComment({
        thread_id: tid,
        entity_type: 'narrative',
        entity_id: narId,
        revision_id: 1,
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        notify_on_complete: false,
        created_at: '2026-06-15T13:06:00.000Z',
        opening_comment: {
          comment_id: `cmt_${tid}`,
          thread_id: tid,
          author_id: 'clara@example.com',
          author_key: 'usr_0123456789abcdef01234567',
          author_name: 'Clara Alder',
          author_role: 'viewer',
          body_md: `Narrative thread ${tid}`,
          is_resolution: false,
          created_at: '2026-06-15T13:06:00.000Z',
        },
      });
    }

    maxBindParamCount = 0;
    const publicWideRes = await publicService.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_deceased',
      principal: { kind: 'anonymous' },
    });
    expect(maxBindParamCount).toBeLessThanOrEqual(75);
    const publicWideIds = new Set(publicWideRes.threads.map((t) => t.thread_id));
    expect(publicWideIds.has('thr_nar_public_d1')).toBe(true);
    expect(publicWideIds.has('thr_nar_living_d1')).toBe(false);
    expect(publicWideIds.has('thr_living_media_d1')).toBe(false);
    expect(publicWideIds.has('thr_wide_89')).toBe(true);
    expect(publicWideRes.threads).toHaveLength(181);

    // Verify D1DiscussionStore.countResearchRequestsByStatus uses idx_discussion_threads_research_queue
    const planRes = await rawDb
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT status, COUNT(*) AS cnt
           FROM discussion_threads
           WHERE deleted_at IS NULL
             AND thread_kind = 'research_request'
           GROUP BY status`
      )
      .all<{ detail?: string }>();
    const planText = planRes.results.map((r) => String(r.detail ?? '')).join(' ');
    expect(planText).toContain('idx_discussion_threads_research_queue');

    // Verify getResearchRequestCounts executes in exactly 1 D1 round-trip
    const editorPrincipal: CallerPrincipal = {
      kind: 'user',
      email: 'thomas@example.com',
      display_name: 'Thomas Alder',
      role: 'editor',
    };
    d1RoundTrips = 0;
    const queueCounts = await stripService.getResearchRequestCounts(editorPrincipal);
    expect(d1RoundTrips).toBe(1);
    expect(queueCounts).toEqual({ all: 100, open: 0, in_progress: 0, answered: 100 });

    // Verify listResearchRequests with 100 answered threads (batched comment chunks + wave entity lookups)
    // executes in bounded O(1) D1 round-trips and respects <= 75 bind params per statement.
    d1RoundTrips = 0;
    maxBindParamCount = 0;
    const allQueueRes = await stripService.listResearchRequests({ principal: editorPrincipal });
    expect(allQueueRes.items).toHaveLength(100);
    expect(allQueueRes.counts).toEqual({ all: 100, open: 0, in_progress: 0, answered: 100 });
    expect(d1RoundTrips).toBeLessThanOrEqual(8);
    expect(maxBindParamCount).toBeLessThanOrEqual(75);
  });
});
