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
      UPGRADE_0020_DB: 'test-discussions-upgrade-0020',
      BOOTSTRAP_UPGRADE_0019_DB: 'test-discussions-bootstrap-upgrade-0019',
      BOOTSTRAP_FRESH_DB: 'test-discussions-bootstrap-fresh',
      BOOTSTRAP_UPGRADE_DB: 'test-discussions-bootstrap-upgrade',
      BATCH_PERF_DB: 'test-discussions-batch-perf',
      NARRATIVE_BATCH_DB: 'test-discussions-narrative-batch',
      UPGRADE_0022_DB: 'test-discussions-upgrade-0022',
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
    expect(d1RoundTrips).toBeLessThanOrEqual(7);
    expect(maxBindParamCount).toBeLessThanOrEqual(75);

    // Verify exact parity between getResearchRequestCounts and listResearchRequests across mixed statuses,
    // soft-deleted research requests, plain comments, and living-linked targets, plus RBAC rejection.
    await expect(stripService.getResearchRequestCounts({ kind: 'anonymous' })).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      stripService.getResearchRequestCounts({
        kind: 'user',
        email: 'clara@example.com',
        display_name: 'Clara Alder',
        role: 'viewer',
      })
    ).rejects.toMatchObject({ status: 403 });

    await discussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_queue_open_living',
      entity_type: 'person',
      entity_id: 'per_living',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'research_request',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      created_at: '2026-06-15T13:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_queue_open_living',
        thread_id: 'thr_queue_open_living',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Living relative research question',
        is_resolution: false,
        created_at: '2026-06-15T13:00:00.000Z',
      },
    });
    await discussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_queue_claimed',
      entity_type: 'person',
      entity_id: 'per_deceased',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'research_request',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      created_at: '2026-06-15T13:01:00.000Z',
      opening_comment: {
        comment_id: 'cmt_queue_claimed',
        thread_id: 'thr_queue_claimed',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Claimed request',
        is_resolution: false,
        created_at: '2026-06-15T13:01:00.000Z',
      },
    });
    await discussionStore.claimResearchRequest({
      thread_id: 'thr_queue_claimed',
      claimed_by_email: 'thomas@example.com',
      claimed_by_name: 'Thomas Alder',
      updated_at: '2026-06-15T13:02:00.000Z',
    });
    await discussionStore.createThreadWithOpeningComment({
      thread_id: 'thr_queue_deleted',
      entity_type: 'person',
      entity_id: 'per_deceased',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'research_request',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      created_at: '2026-06-15T13:03:00.000Z',
      opening_comment: {
        comment_id: 'cmt_queue_deleted',
        thread_id: 'thr_queue_deleted',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Deleted request must be excluded from counts and list',
        is_resolution: false,
        created_at: '2026-06-15T13:03:00.000Z',
      },
    });
    await discussionStore.softDeleteComment('cmt_queue_deleted', '2026-06-15T13:04:00.000Z');

    const mixedCounts = await stripService.getResearchRequestCounts(editorPrincipal);
    const mixedList = await stripService.listResearchRequests({ principal: editorPrincipal });
    const openOnly = await stripService.listResearchRequests({ status: 'open', principal: editorPrincipal });
    const inProgressOnly = await stripService.listResearchRequests({
      status: 'in_progress',
      principal: editorPrincipal,
    });
    const answeredOnly = await stripService.listResearchRequests({
      status: 'answered',
      principal: editorPrincipal,
    });

    expect(mixedCounts).toEqual({ all: 102, open: 1, in_progress: 1, answered: 100 });
    expect(mixedList.counts).toEqual(mixedCounts);
    expect(mixedList.items).toHaveLength(102);
    expect(openOnly.items).toHaveLength(1);
    expect(openOnly.items[0]?.thread_id).toBe('thr_queue_open_living');
    expect(openOnly.items[0]?.is_living_linked).toBe(true);
    expect(openOnly.items[0]?.entity_title).toBe('Living relative');
    expect(openOnly.counts).toEqual(mixedCounts);
    expect(inProgressOnly.items).toHaveLength(1);
    expect(inProgressOnly.items[0]?.thread_id).toBe('thr_queue_claimed');
    expect(answeredOnly.items).toHaveLength(100);
    expect(mixedList.items.some((item) => item.thread_id === 'thr_queue_deleted')).toBe(false);
  });

  it('applies migration 0020 cleanly on 0001..0019 databases, uses COVERING INDEX for rate limits, and provisions index via autoBootstrap', async () => {
    // 1. Upgrade from 0001..0019 -> 0020_discussion_comments_author_created_index.sql
    const upgradeDb = (await mf.getD1Database('UPGRADE_0020_DB')) as unknown as D1Database;
    await applyMigrationsThrough(upgradeDb, 19);

    const beforeIdx = await upgradeDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_discussion_comments_author_created'"
      )
      .first<{ name: string }>();
    expect(beforeIdx).toBeNull();

    await applyMigrationFile(upgradeDb, '0020_discussion_comments_author_created_index.sql');

    const afterIdx = await upgradeDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_discussion_comments_author_created'"
      )
      .first<{ name: string }>();
    expect(afterIdx?.name).toBe('idx_discussion_comments_author_created');

    // EXPLAIN QUERY PLAN for countRecentCommentsByAuthor must use COVERING INDEX idx_discussion_comments_author_created
    const planRes = await upgradeDb
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT COUNT(*) AS cnt
         FROM discussion_comments
         WHERE author_id = ? AND created_at > ?`
      )
      .bind('clara@example.com', '2026-06-15T00:00:00.000Z')
      .all<{ detail?: unknown }>();
    const planDetails = planRes.results.map((row) => String(row.detail ?? '')).join('\n');
    expect(planDetails).toContain('USING COVERING INDEX idx_discussion_comments_author_created');

    // Soft-deleted comments remain counted by countRecentCommentsByAuthor (no WHERE deleted_at IS NULL partial filter)
    const store = new D1DiscussionStore(upgradeDb);
    await store.createThreadWithOpeningComment({
      thread_id: 'thr_idx_1',
      entity_type: 'person',
      entity_id: 'per_arthur',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'comment',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      created_at: '2026-06-15T12:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_idx_1',
        thread_id: 'thr_idx_1',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Comment before soft-delete',
        is_resolution: false,
        created_at: '2026-06-15T12:00:00.000Z',
      },
    });
    await store.softDeleteComment('cmt_idx_1', '2026-06-15T12:01:00.000Z');
    expect(await store.countRecentCommentsByAuthor('clara@example.com', '2026-06-15T11:00:00.000Z')).toBe(1);

    // 2. autoBootstrap creates idx_discussion_comments_author_created on upgraded 0001..0019 DBs
    const bootstrapUpgradeDb = (await mf.getD1Database('BOOTSTRAP_UPGRADE_0019_DB')) as unknown as D1Database;
    await applyMigrationsThrough(bootstrapUpgradeDb, 19);
    const bootRes = await ensureD1SchemaBootstrapped(bootstrapUpgradeDb);
    expect(bootRes.bootstrapped).toBe(false);

    const bootUpgradeIdx = await bootstrapUpgradeDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_discussion_comments_author_created'"
      )
      .first<{ name: string }>();
    expect(bootUpgradeIdx?.name).toBe('idx_discussion_comments_author_created');

    // 3. autoBootstrap also created idx_discussion_comments_author_created on fresh DB
    const freshDb = (await mf.getD1Database('BOOTSTRAP_FRESH_DB')) as unknown as D1Database;
    const freshIdx = await freshDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_discussion_comments_author_created'"
      )
      .first<{ name: string }>();
    expect(freshIdx?.name).toBe('idx_discussion_comments_author_created');
  });

  it('batches getThreadById, addReply, claimResearchRequest, and completeResearchRequest into minimal D1 round-trips', async () => {
    const rawDb = (await mf.getD1Database('UPGRADE_0020_DB')) as unknown as D1Database;

    let d1RoundTrips = 0;
    let batchCalls = 0;
    const rawStmtMap = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
    const proxiedDb: D1Database = {
      prepare(query: string): D1PreparedStatement {
        const realStmt = rawDb.prepare(query);
        const wrap = (inner: D1PreparedStatement): D1PreparedStatement => {
          const wrapped: D1PreparedStatement = {
            bind(...values: unknown[]): D1PreparedStatement {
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
        batchCalls += 1;
        const unwrapped = statements.map((s) => rawStmtMap.get(s) ?? s);
        return rawDb.batch<T>(unwrapped);
      },
      exec(query: string) {
        d1RoundTrips += 1;
        return rawDb.exec(query);
      },
    };

    const store = new D1DiscussionStore(proxiedDb);
    await store.createThreadWithOpeningComment({
      thread_id: 'thr_batch_1',
      entity_type: 'person',
      entity_id: 'per_arthur',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'research_request',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: true,
      created_at: '2026-06-15T12:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_batch_1',
        thread_id: 'thr_batch_1',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Research question for batch test',
        is_resolution: false,
        created_at: '2026-06-15T12:00:00.000Z',
      },
    });

    // getThreadById: 1 D1 round-trip via 1 db.batch call
    d1RoundTrips = 0;
    batchCalls = 0;
    const loaded = await store.getThreadById('thr_batch_1');
    expect(loaded?.thread_id).toBe('thr_batch_1');
    expect(loaded?.comments).toHaveLength(1);
    expect(d1RoundTrips).toBe(1);
    expect(batchCalls).toBe(1);

    // getThreadById returns null for missing and soft-deleted threads in 1 batch call
    d1RoundTrips = 0;
    batchCalls = 0;
    expect(await store.getThreadById('thr_missing_batch')).toBeNull();
    expect(d1RoundTrips).toBe(1);
    expect(batchCalls).toBe(1);

    d1RoundTrips = 0;
    batchCalls = 0;
    expect(await store.getThreadById('thr_idx_1')).toBeNull();
    expect(d1RoundTrips).toBe(1);
    expect(batchCalls).toBe(1);

    // DiscussionService.addReply: 2 D1 round-trips (countRecentCommentsByAuthor + insertComment batch)
    const clock: Clock = {
      now: () => new Date('2026-06-15T12:05:00.000Z'),
      nowIso: () => '2026-06-15T12:05:00.000Z',
      currentYear: () => 2026,
    };
    const siteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        description: 'Synthetic batch test archive.',
      },
      brand: { canonicalUrl: 'https://archive.example.com' },
      privacy: { livingCutoffYears: 110, stripLivingPortraits: true, referenceYear: 2026 },
    });
    const service = new DiscussionService({
      repository: createD1ArchiveRepository(proxiedDb, { privacyConfig: siteConfig.privacy, clock }),
      discussionStore: store,
      emailSender: {
        configured: false,
        async sendMagicLink() {},
        async sendEmail() {
          return { messageId: 'noop' };
        },
      },
      clock,
      siteConfig,
      sessionSecret: 'd1-batch-test-secret-0123456789ab',
      mode: 'private',
    });

    d1RoundTrips = 0;
    batchCalls = 0;
    const reply = await service.addReply({
      threadId: 'thr_batch_1',
      input: { body_md: 'Batched reply' },
      principal: {
        kind: 'user',
        email: 'thomas@example.com',
        display_name: 'Thomas Alder',
        role: 'editor',
      },
    });
    expect(reply.body_md).toBe('Batched reply');
    expect(d1RoundTrips).toBe(2);
    expect(batchCalls).toBe(1);

    // claimResearchRequest: 1 batched D1 round-trip returning updated thread with comments
    d1RoundTrips = 0;
    batchCalls = 0;
    const claimed = await store.claimResearchRequest({
      thread_id: 'thr_batch_1',
      claimed_by_email: 'thomas@example.com',
      claimed_by_name: 'Thomas Alder',
      updated_at: '2026-06-15T12:06:00.000Z',
    });
    expect(claimed?.status).toBe('in_progress');
    expect(claimed?.claimed_by_email).toBe('thomas@example.com');
    expect(claimed?.comments).toHaveLength(2);
    expect(d1RoundTrips).toBe(1);
    expect(batchCalls).toBe(1);

    // claimResearchRequest returns null in 1 batched D1 round-trip when status guard fails
    d1RoundTrips = 0;
    batchCalls = 0;
    const secondClaim = await store.claimResearchRequest({
      thread_id: 'thr_batch_1',
      claimed_by_email: 'steward@example.org',
      claimed_by_name: 'Alex Steward',
      updated_at: '2026-06-15T12:07:00.000Z',
    });
    expect(secondClaim).toBeNull();
    expect(d1RoundTrips).toBe(1);
    expect(batchCalls).toBe(1);

    // completeResearchRequest: 1 batched D1 round-trip returning updated thread including resolution comment
    d1RoundTrips = 0;
    batchCalls = 0;
    const completed = await store.completeResearchRequest({
      thread_id: 'thr_batch_1',
      resolution_summary: 'Resolved in one batch.',
      linked_sources: [{ id: 'src_1900', title: '1900 Census', kind: 'source' }],
      resolution_comment: {
        comment_id: 'cmt_batch_res',
        thread_id: 'thr_batch_1',
        author_id: 'thomas@example.com',
        author_key: 'usr_fedcba9876543210fedcba98',
        author_name: 'Thomas Alder',
        author_role: 'editor',
        body_md: 'Resolved in one batch.',
        is_resolution: true,
        created_at: '2026-06-15T12:08:00.000Z',
      },
      completed_at: '2026-06-15T12:08:00.000Z',
    });
    expect(completed?.status).toBe('answered');
    expect(completed?.resolution_summary).toBe('Resolved in one batch.');
    expect(completed?.comments).toHaveLength(3);
    expect(completed?.comments.some((c) => c.comment_id === 'cmt_batch_res' && c.is_resolution)).toBe(true);
    expect(d1RoundTrips).toBe(1);
    expect(batchCalls).toBe(1);

    // completeResearchRequest returns null in 1 batched D1 round-trip when status guard fails
    d1RoundTrips = 0;
    batchCalls = 0;
    const duplicateComplete = await store.completeResearchRequest({
      thread_id: 'thr_batch_1',
      resolution_summary: 'Duplicate resolution',
      linked_sources: [],
      resolution_comment: {
        comment_id: 'cmt_batch_res_dup',
        thread_id: 'thr_batch_1',
        author_id: 'thomas@example.com',
        author_key: 'usr_fedcba9876543210fedcba98',
        author_name: 'Thomas Alder',
        author_role: 'editor',
        body_md: 'Duplicate resolution',
        is_resolution: true,
        created_at: '2026-06-15T12:09:00.000Z',
      },
      completed_at: '2026-06-15T12:09:00.000Z',
    });
    expect(duplicateComplete).toBeNull();
    expect(d1RoundTrips).toBe(1);
    expect(batchCalls).toBe(1);
  });

  it('filters linked narratives in SQLite without body_md, chunks listThreadsForEntities over 75 IDs, and keeps person discussion D1 round-trips constant', async () => {
    const rawDb = (await mf.getD1Database('NARRATIVE_BATCH_DB')) as unknown as D1Database;
    await applyMigrationsThrough(rawDb, 9999);

    const clock: Clock = {
      now: () => new Date('2026-06-15T12:00:00.000Z'),
      nowIso: () => '2026-06-15T12:00:00.000Z',
      currentYear: () => 2026,
    };
    const siteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        description: 'Synthetic D1 narrative batch test archive.',
      },
      brand: { canonicalUrl: 'https://archive.example.com' },
      privacy: { livingCutoffYears: 110, stripLivingPortraits: true, referenceYear: 2026 },
    });

    const rawRepo = createD1ArchiveRepository(rawDb, { privacyConfig: siteConfig.privacy, clock });
    const rawStore = new D1DiscussionStore(rawDb);

    // Seed persons, living media, and narratives with edge cases
    const prose = 'Archival story prose paragraph for byte-size verification. '.repeat(80);
    await rawRepo.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Alex Steward', author_type: 'human' },
      nowIso: '2026-06-01T12:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_arthur',
          slug: 'arthur-alder',
          expected_parent_revision_id: null,
          summary: 'Seed Arthur',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_arthur',
            slug: 'arthur-alder',
            full_name: 'Arthur Alder',
            given_name: 'Arthur',
            surname: 'Alder',
            is_living: false,
            birth_edtf: '1884-03-14',
            death_edtf: '1958-11-02',
          },
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_living',
          slug: 'maya-alder',
          expected_parent_revision_id: null,
          summary: 'Seed Maya',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'per_living',
            slug: 'maya-alder',
            full_name: 'Maya Alder',
            given_name: 'Maya',
            surname: 'Alder',
            is_living: true,
            birth_edtf: '1994-01-01',
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_living_photo',
          expected_parent_revision_id: null,
          summary: 'Seed living portrait',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'med_living_photo',
            kind: 'portrait',
            title: 'Maya Portrait',
            file: '/media/maya.jpg',
            person_id: 'per_living',
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_edge_subject',
          slug: 'edge-subject',
          expected_parent_revision_id: null,
          summary: 'Trimmed subject_person_id',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_edge_subject',
            slug: 'edge-subject',
            title: 'Edge Subject',
            subject_person_id: ' \tper_arthur\n ',
            person_ids: [42, 'per_other'],
            event_ids: [],
            living_redacted: 1,
            body_md: prose,
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_edge_array',
          slug: 'edge-array',
          expected_parent_revision_id: null,
          summary: 'Trimmed person_ids entry',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'nar_edge_array',
            slug: 'edge-array',
            title: 'Edge Array',
            subject_person_id: 999,
            person_ids: [true, '  per_arthur  '],
            event_ids: [],
            body_md: prose,
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_edge_redacted',
          slug: 'edge-redacted',
          expected_parent_revision_id: null,
          summary: 'Strict boolean living_redacted',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'nar_edge_redacted',
            slug: 'edge-redacted',
            title: 'Edge Redacted',
            subject_person_id: 'per_arthur',
            person_ids: [],
            event_ids: [],
            living_redacted: true,
            body_md: prose,
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_prefix_collision',
          slug: 'prefix-collision',
          expected_parent_revision_id: null,
          summary: 'Partial ID prefix must not collide with per_arthur',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'nar_prefix_collision',
            slug: 'prefix-collision',
            title: 'Prefix Collision',
            subject_person_id: 'per_arthur_2',
            person_ids: ['per_arthur10', 'per_arthur_other'],
            event_ids: [],
            body_md: prose,
          },
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_soft_deleted',
          slug: 'soft-deleted',
          expected_parent_revision_id: null,
          summary: 'Soft-deleted linked narrative must be excluded',
          has_primary_source: false,
          soft_delete: true,
          before_json: null,
          after_json: {
            id: 'nar_soft_deleted',
            slug: 'soft-deleted',
            title: 'Soft Deleted',
            subject_person_id: 'per_arthur',
            person_ids: ['per_arthur'],
            event_ids: [],
            body_md: prose,
          },
        },
      ],
    });

    // Verify D1EntityReadStore.listLinkedNarrativesForPerson semantics directly
    const linkedEdge = await rawRepo.listLinkedNarrativesForPerson?.('per_arthur');
    expect(linkedEdge?.map((r) => r.entity_id)).toEqual([
      'nar_edge_array',
      'nar_edge_redacted',
      'nar_edge_subject',
    ]);
    // living_redacted: 1 (numeric) must NOT be treated as boolean true; only JSON true is true
    expect(linkedEdge?.find((r) => r.entity_id === 'nar_edge_subject')?.living_redacted).toBe(false);
    expect(linkedEdge?.find((r) => r.entity_id === 'nar_edge_redacted')?.living_redacted).toBe(true);
    // Numeric/boolean entries in person_ids are stripped, strings preserved
    expect(linkedEdge?.find((r) => r.entity_id === 'nar_edge_array')?.person_ids).toEqual(['  per_arthur  ']);

    // Instrument D1Database to count round-trips and measure result payload bytes
    let d1RoundTrips = 0;
    let d1BatchCalls = 0;
    let narrativeQueryBytes = 0;
    const rawStmtMap = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
    const stmtSqlMap = new WeakMap<D1PreparedStatement, string>();
    const proxiedDb: D1Database = {
      prepare(query: string): D1PreparedStatement {
        const realStmt = rawDb.prepare(query);
        const wrap = (inner: D1PreparedStatement, sql: string): D1PreparedStatement => {
          const wrapped: D1PreparedStatement = {
            bind(...values: unknown[]): D1PreparedStatement {
              return wrap(inner.bind(...values), sql);
            },
            first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
              d1RoundTrips += 1;
              return colName !== undefined ? inner.first<T>(colName) : inner.first<T>();
            },
            run<T = Record<string, unknown>>() {
              d1RoundTrips += 1;
              return inner.run<T>();
            },
            async all<T = Record<string, unknown>>() {
              d1RoundTrips += 1;
              const res = await inner.all<T>();
              if (/FROM entities/i.test(sql) && /narrative/i.test(sql)) {
                narrativeQueryBytes += Buffer.byteLength(JSON.stringify(res.results), 'utf8');
              }
              return res;
            },
          };
          rawStmtMap.set(wrapped, inner);
          stmtSqlMap.set(wrapped, sql);
          return wrapped;
        };
        return wrap(realStmt, query);
      },
      async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]) {
        d1RoundTrips += 1;
        d1BatchCalls += 1;
        const unwrapped = statements.map((s) => rawStmtMap.get(s) ?? s);
        const results = await rawDb.batch<T>(unwrapped);
        for (let i = 0; i < statements.length; i += 1) {
          const sql = stmtSqlMap.get(statements[i]!) ?? '';
          if (/FROM entities/i.test(sql) && /narrative/i.test(sql)) {
            narrativeQueryBytes += Buffer.byteLength(JSON.stringify(results[i]?.results ?? []), 'utf8');
          }
        }
        return results;
      },
      exec(query: string) {
        d1RoundTrips += 1;
        return rawDb.exec(query);
      },
    };

    const proxiedStore = new D1DiscussionStore(proxiedDb);

    // Empty entityIds short-circuits with 0 round-trips
    d1RoundTrips = 0;
    expect(await proxiedStore.listThreadsForEntities('narrative', [])).toEqual([]);
    expect(d1RoundTrips).toBe(0);

    // Single-chunk equal-timestamp tie-breaking: thread_id ASC must be deterministic within one SQL chunk
    await rawStore.createThreadWithOpeningComment({
      thread_id: 'thr_tie_z',
      entity_type: 'narrative',
      entity_id: 'nar_tie_1',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'comment',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      created_at: '2026-06-09T10:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_tie_z',
        thread_id: 'thr_tie_z',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Tie Z',
        is_resolution: false,
        created_at: '2026-06-09T10:00:00.000Z',
      },
    });
    await rawStore.createThreadWithOpeningComment({
      thread_id: 'thr_tie_a',
      entity_type: 'narrative',
      entity_id: 'nar_tie_2',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'comment',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      created_at: '2026-06-09T10:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_tie_a',
        thread_id: 'thr_tie_a',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Tie A',
        is_resolution: false,
        created_at: '2026-06-09T10:00:00.000Z',
      },
    });
    const singleChunkTie = await proxiedStore.listThreadsForEntities('narrative', ['nar_tie_1', 'nar_tie_2']);
    expect(singleChunkTie.map((t) => t.thread_id)).toEqual(['thr_tie_a', 'thr_tie_z']);

    // Over-75 entity ID chunking: seed threads across 80 entity IDs (chunk 1 + chunk 2)
    const manyEntityIds = Array.from({ length: 80 }, (_, idx) => `nar_chunk_${String(idx).padStart(3, '0')}`);
    await rawStore.createThreadWithOpeningComment({
      thread_id: 'thr_chunk_b',
      entity_type: 'narrative',
      entity_id: manyEntityIds[0]!,
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'comment',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      created_at: '2026-06-10T10:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_chunk_b',
        thread_id: 'thr_chunk_b',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Chunk 1 thread',
        is_resolution: false,
        created_at: '2026-06-10T10:00:00.000Z',
      },
    });
    await rawStore.createThreadWithOpeningComment({
      thread_id: 'thr_chunk_a',
      entity_type: 'narrative',
      entity_id: manyEntityIds[79]!,
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'comment',
      author_id: 'clara@example.com',
      author_key: 'usr_0123456789abcdef01234567',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      created_at: '2026-06-10T10:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_chunk_a',
        thread_id: 'thr_chunk_a',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Chunk 2 thread',
        is_resolution: false,
        created_at: '2026-06-10T10:00:00.000Z',
      },
    });

    d1RoundTrips = 0;
    d1BatchCalls = 0;
    // Include duplicates to verify deduplication
    const chunkedThreads = await proxiedStore.listThreadsForEntities('narrative', [
      ...manyEntityIds,
      manyEntityIds[0]!,
      manyEntityIds[79]!,
    ]);
    expect(chunkedThreads.map((t) => t.thread_id)).toEqual(['thr_chunk_a', 'thr_chunk_b']);
    expect(chunkedThreads[0]?.comments).toHaveLength(1);
    expect(chunkedThreads[1]?.comments).toHaveLength(1);
    // 1 db.batch for 2 thread chunks + 1 db.batch for comment hydration = 2 round-trips
    expect(d1RoundTrips).toBe(2);
    expect(d1BatchCalls).toBe(2);

    // Seed 147 more narratives (150 total with ~4.6 KiB prose each) and measure 2 linked vs 10 linked
    const extraOps = [];
    for (let i = 0; i < 147; i += 1) {
      const id = `nar_scale_${String(i).padStart(3, '0')}`;
      extraOps.push({
        action: 'create' as const,
        entity_type: 'narrative' as const,
        entity_id: id,
        slug: `scale-${i}`,
        expected_parent_revision_id: null,
        summary: `Seed scale narrative ${i}`,
        has_primary_source: false,
        before_json: null,
        after_json: {
          id,
          slug: `scale-${i}`,
          title: `Scale ${i}`,
          subject_person_id: i < 10 ? 'per_arthur' : 'per_unrelated',
          person_ids: [],
          event_ids: [],
          body_md: prose,
        },
      });
    }
    for (let i = 0; i < extraOps.length; i += 25) {
      await rawRepo.commitAtomicMutations({
        batch_id: null,
        author: { author_id: 'steward@example.org', author_name: 'Alex Steward', author_type: 'human' },
        nowIso: '2026-06-02T12:00:00.000Z',
        operations: extraOps.slice(i, i + 25),
      });
    }

    // Seed 1 thread on person, 1 thread on each of 2 initial clean narratives + 1 living-media thread
    const seedThread = async (
      threadId: string,
      entityType: 'person' | 'narrative',
      entityId: string,
      createdAt: string,
      mediaId?: string
    ) => {
      await rawStore.createThreadWithOpeningComment({
        thread_id: threadId,
        entity_type: entityType,
        entity_id: entityId,
        revision_id: 1,
        anchor: mediaId
          ? { kind: 'media_region', media_id: mediaId, x: 0.1, y: 0.1, w: 0.2, h: 0.2, revision_id: 1 }
          : { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        author_id: 'clara@example.com',
        author_key: 'usr_0123456789abcdef01234567',
        author_name: 'Clara Alder',
        notify_on_complete: false,
        created_at: createdAt,
        opening_comment: {
          comment_id: `cmt_${threadId}`,
          thread_id: threadId,
          author_id: 'clara@example.com',
          author_key: 'usr_0123456789abcdef01234567',
          author_name: 'Clara Alder',
          author_role: 'viewer',
          body_md: `Comment on ${threadId}`,
          is_resolution: false,
          created_at: createdAt,
        },
      });
    };

    await seedThread('thr_scale_person', 'person', 'per_arthur', '2026-06-11T09:00:00.000Z');
    await seedThread('thr_scale_0', 'narrative', 'nar_scale_000', '2026-06-11T09:01:00.000Z');
    await seedThread('thr_scale_1', 'narrative', 'nar_scale_001', '2026-06-11T09:02:00.000Z');
    await seedThread(
      'thr_scale_living_media',
      'narrative',
      'nar_scale_001',
      '2026-06-11T09:03:00.000Z',
      'med_living_photo'
    );
    await seedThread('thr_scale_redacted', 'narrative', 'nar_edge_redacted', '2026-06-11T09:04:00.000Z');

    const service = new DiscussionService({
      repository: createD1ArchiveRepository(proxiedDb, { privacyConfig: siteConfig.privacy, clock }),
      discussionStore: proxiedStore,
      emailSender: {
        configured: false,
        async sendMagicLink() {},
        async sendEmail() {
          return { messageId: 'noop' };
        },
      },
      clock,
      siteConfig,
      sessionSecret: 'd1-narrative-batch-secret-0123456',
      mode: 'public',
    });

    // Measure with 2 linked narratives having threads (out of 150 total narratives)
    d1RoundTrips = 0;
    narrativeQueryBytes = 0;
    const resBeforeMoreThreads = await service.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: { kind: 'anonymous' },
    });
    const roundTripsWith2 = d1RoundTrips;
    const narrativeBytesWith2 = narrativeQueryBytes;

    expect(resBeforeMoreThreads.threads.map((t) => t.thread_id)).toEqual([
      'thr_scale_person',
      'thr_scale_0',
      'thr_scale_1',
    ]);
    expect(resBeforeMoreThreads.entity_revisions?.['narrative.nar_scale_000']).toBeTypeOf('number');
    expect(resBeforeMoreThreads.entity_revisions?.['narrative.nar_scale_001']).toBeTypeOf('number');
    expect(resBeforeMoreThreads.entity_revisions?.['narrative.nar_edge_redacted']).toBeUndefined();

    // Now add threads to 8 more linked narratives (10 linked narratives with threads)
    for (let i = 2; i < 10; i += 1) {
      await seedThread(
        `thr_scale_more_${i}`,
        'narrative',
        `nar_scale_${String(i).padStart(3, '0')}`,
        `2026-06-11T10:${String(i).padStart(2, '0')}:00.000Z`
      );
    }

    d1RoundTrips = 0;
    narrativeQueryBytes = 0;
    const resWith10 = await service.listEntityDiscussions({
      entityType: 'person',
      entityId: 'per_arthur',
      principal: { kind: 'anonymous' },
    });
    const roundTripsWith10 = d1RoundTrips;
    const narrativeBytesWith10 = narrativeQueryBytes;

    expect(resWith10.threads).toHaveLength(11);
    // Constant D1 round-trips as linked narrative threads scale from 2 to 10
    expect(roundTripsWith10).toBe(roundTripsWith2);
    expect(roundTripsWith10).toBeLessThanOrEqual(9);
    // Narrative query reads only lightweight metadata (< 10 KiB), never full 150-narrative body_md (> 600 KiB)
    expect(narrativeBytesWith2).toBeLessThan(10 * 1024);
    expect(narrativeBytesWith10).toBeLessThan(10 * 1024);
  });

  it('applies migration 0022, persists discussion alert preferences, lists windowed threads, and enforces atomic D1 cooldowns', async () => {
    const db = (await mf.getD1Database('UPGRADE_0022_DB')) as unknown as D1Database;
    await applyMigrationsThrough(db, 22);

    const clock = {
      now: () => new Date('2026-06-15T12:00:00.000Z'),
      nowIso: () => '2026-06-15T12:00:00.000Z',
      currentYear: () => 2026,
    };
    const repo = createD1ArchiveRepository(db, { clock });
    const store = new D1DiscussionStore(db);

    await repo.upsertUser({
      email: 'editor@example.com',
      display_name: 'Thomas Alder',
      role: 'editor',
      added_by: 'admin@example.com',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: '2026-06-01T00:00:00.000Z',
    });

    await repo.setUserDiscussionEmailPreferences?.('editor@example.com', {
      discussion_reply_email_opt_out: true,
      research_request_alert_opt_out: true,
    });

    const loadedUser = await repo.getUser('editor@example.com');
    expect(loadedUser?.research_email_opt_out).toBe(false);
    expect(loadedUser?.discussion_reply_email_opt_out).toBe(true);
    expect(loadedUser?.research_request_alert_opt_out).toBe(true);

    const listedUsers = await repo.listUsers();
    const editorInList = listedUsers.find((u) => u.email === 'editor@example.com');
    expect(editorInList?.discussion_reply_email_opt_out).toBe(true);
    expect(editorInList?.research_request_alert_opt_out).toBe(true);

    // Seed two threads: one inside window, one outside window
    await store.createThreadWithOpeningComment({
      thread_id: 'thr_win_in',
      entity_type: 'person',
      entity_id: 'per_arthur',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'research_request',
      notify_on_complete: true,
      author_id: 'clara@example.com',
      author_key: 'act_clara',
      author_name: 'Clara Alder',
      created_at: '2026-06-14T10:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_win_in_1',
        thread_id: 'thr_win_in',
        author_id: 'clara@example.com',
        author_key: 'act_clara',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Inside digest window',
        is_resolution: false,
        created_at: '2026-06-14T10:00:00.000Z',
      },
    });
    await store.createThreadWithOpeningComment({
      thread_id: 'thr_win_out',
      entity_type: 'person',
      entity_id: 'per_arthur',
      revision_id: 1,
      anchor: { kind: 'whole_entity', revision_id: 1 },
      thread_kind: 'comment',
      notify_on_complete: false,
      author_id: 'clara@example.com',
      author_key: 'act_clara',
      author_name: 'Clara Alder',
      created_at: '2026-05-01T10:00:00.000Z',
      opening_comment: {
        comment_id: 'cmt_win_out_1',
        thread_id: 'thr_win_out',
        author_id: 'clara@example.com',
        author_key: 'act_clara',
        author_name: 'Clara Alder',
        author_role: 'viewer',
        body_md: 'Outside digest window',
        is_resolution: false,
        created_at: '2026-05-01T10:00:00.000Z',
      },
    });

    const windowed = await store.listThreadsInWindow({
      from: '2026-06-08T00:00:00.000Z',
      to: '2026-06-15T23:59:59.000Z',
      limit: 50,
    });
    expect(windowed.map((t) => t.thread_id)).toEqual(['thr_win_in']);
    expect(windowed[0]?.comments).toHaveLength(1);

    // Atomic cooldown claim, suppress inside window, release on error, and re-claim
    const firstClaim = await store.claimNotificationCooldown({
      thread_id: 'thr_win_in',
      recipient_email: 'clara@example.com',
      now_iso: '2026-06-15T12:00:00.000Z',
      cooldown_cutoff_iso: '2026-06-15T11:45:00.000Z',
    });
    expect(firstClaim).toBe(true);

    const suppressedClaim = await store.claimNotificationCooldown({
      thread_id: 'thr_win_in',
      recipient_email: 'clara@example.com',
      now_iso: '2026-06-15T12:05:00.000Z',
      cooldown_cutoff_iso: '2026-06-15T11:50:00.000Z',
    });
    expect(suppressedClaim).toBe(false);

    // After cooldown expires -> allowed
    const expiredClaim = await store.claimNotificationCooldown({
      thread_id: 'thr_win_in',
      recipient_email: 'clara@example.com',
      now_iso: '2026-06-15T12:20:00.000Z',
      cooldown_cutoff_iso: '2026-06-15T12:05:00.000Z',
    });
    expect(expiredClaim).toBe(true);

    // Release on delivery failure allows immediate retry
    await store.releaseNotificationCooldown({
      thread_id: 'thr_win_in',
      recipient_email: 'clara@example.com',
      sent_at: '2026-06-15T12:20:00.000Z',
    });
    const retryClaim = await store.claimNotificationCooldown({
      thread_id: 'thr_win_in',
      recipient_email: 'clara@example.com',
      now_iso: '2026-06-15T12:21:00.000Z',
      cooldown_cutoff_iso: '2026-06-15T12:06:00.000Z',
    });
    expect(retryClaim).toBe(true);
  });
});
