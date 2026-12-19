import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asRevisionId } from '@kinloom/core';
import { FixedClock } from '@kinloom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { createMiniflareWorker } from '../../testing/createMiniflareWorker.js';
import type { D1Database } from '../../types.js';
import { createD1ArchiveRepository } from '../d1Repository.js';
import { CORE_BOOTSTRAP_STATEMENTS, ensureD1SchemaBootstrapped } from './autoBootstrap.js';
import { backfillPortraitMediaLinks, PORTRAIT_MEDIA_LINKS_LOOKUP_SQL } from './portraitMediaLinks.js';
import { getD1SchemaCapability } from './schemaCapabilities.js';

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
  '0011_revision_batches.sql',
  '0012_magic_link_next_path.sql',
  '0013_user_calendar_token_nonce.sql',
  '0014_revisions_type_rev_index.sql',
  '0015_media_url_references.sql',
  '0016_user_podcast_token_nonce.sql',
  '0017_discussion_threads_and_viewer_role.sql',
  '0018_portrait_media_links.sql',
  '0019_backfill_entity_cursors.sql',
] as const;

async function applySqlFile(db: D1Database, fileName: string): Promise<void> {
  const fullPath = resolve(THIS_DIR, '../../../migrations', fileName);
  const raw = readFileSync(fullPath, 'utf8');
  const statements = raw
    .split(/;\s*(?:\r?\n|$)/)
    .map((chunk) =>
      chunk
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim()
    )
    .filter((chunk) => chunk.length > 0);
  for (const sql of statements) {
    await db.prepare(sql).run();
  }
}

const AUTHOR = {
  author_id: 'steward@example.org',
  author_name: 'Steward',
  author_type: 'human' as const,
};

describe('portrait_media_links projection table (Miniflare D1)', () => {
  const mf = createMiniflareWorker({
    d1Databases: {
      MIGRATED_DB: 'test-portrait-links-migrated',
      LIFECYCLE_DB: 'test-portrait-links-lifecycle',
      BACKFILL_DB: 'test-portrait-links-backfill',
      PERSISTED_CURSOR_DB: 'test-portrait-links-persisted-cursor',
      PRE_0019_DB: 'test-portrait-links-pre-0019',
      LEGACY_PRE_0018_DB: 'test-portrait-links-pre-0018',
    },
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('EXPLAIN QUERY PLAN across migrations 0001-0019 uses portrait_media_links primary key search with zero scan of entities', async () => {
    const db = (await mf.getD1Database('MIGRATED_DB')) as unknown as D1Database;
    for (const file of MIGRATION_FILES) {
      await applySqlFile(db, file);
    }

    const planRes = await db
      .prepare(`EXPLAIN QUERY PLAN ${PORTRAIT_MEDIA_LINKS_LOOKUP_SQL}`)
      .bind('per_target')
      .all<{ detail?: string }>();
    const details = planRes.results.map((row) => String(row.detail ?? ''));
    const combined = details.join('\n');

    expect(combined).toMatch(/SEARCH pml USING (COVERING )?INDEX sqlite_autoindex_portrait_media_links_1/i);
    expect(combined).toMatch(/SEARCH e USING INDEX sqlite_autoindex_entities_1/i);
    expect(combined).not.toMatch(/\bSCAN\b/i);
  });

  it('maintains portrait_media_links atomically across create, update, delete, restore, and revert', async () => {
    const db = (await mf.getD1Database('LIFECYCLE_DB')) as unknown as D1Database;
    await ensureD1SchemaBootstrapped(db);
    const clock = new FixedClock('2026-12-10T12:00:00Z');
    const repo = createD1ArchiveRepository(db, { clock });

    const basePortrait = {
      id: 'med_p1',
      kind: 'portrait',
      person_id: 'per_alice',
      person_ids: ['per_alice', 'per_bob'],
      file: '/media/portrait-1.jpg',
      caption: 'Family portrait',
    };

    // 1. Create portrait media linked to per_alice and per_bob
    const createRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_p1',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: basePortrait,
          summary: 'Create portrait media',
        },
      ],
    });
    expect(createRes.kind).toBe('committed');
    const rev1 = createRes.kind === 'committed' ? createRes.head_revision_id : asRevisionId(1);
    const listPortraits = (personId: string) => {
      if (!repo.listPortraitMediaForPerson) {
        throw new Error('listPortraitMediaForPerson not implemented');
      }
      return repo.listPortraitMediaForPerson(personId);
    };
    expect((await listPortraits('per_alice')).map((m) => m.id)).toEqual(['med_p1']);
    expect((await listPortraits('per_bob')).map((m) => m.id)).toEqual(['med_p1']);

    // 2. Update: unlink per_bob, link per_clara
    const updatedPortrait = {
      ...basePortrait,
      person_id: 'per_alice',
      person_ids: ['per_alice', 'per_clara'],
    };
    const updateRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:01:00Z',
      operations: [
        {
          action: 'update',
          entity_type: 'media',
          entity_id: 'med_p1',
          expected_parent_revision_id: rev1,
          has_primary_source: true,
          before_json: basePortrait,
          after_json: updatedPortrait,
          summary: 'Update portrait links',
        },
      ],
    });
    expect(updateRes.kind).toBe('committed');
    const rev2 = updateRes.kind === 'committed' ? updateRes.head_revision_id : asRevisionId(2);
    expect((await listPortraits('per_alice')).map((m) => m.id)).toEqual(['med_p1']);
    expect(await listPortraits('per_bob')).toEqual([]);
    expect((await listPortraits('per_clara')).map((m) => m.id)).toEqual(['med_p1']);

    // 3. Soft-delete removes links
    const deleteRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:02:00Z',
      operations: [
        {
          action: 'delete',
          entity_type: 'media',
          entity_id: 'med_p1',
          expected_parent_revision_id: rev2,
          has_primary_source: false,
          before_json: updatedPortrait,
          after_json: null,
          soft_delete: true,
          summary: 'Soft-delete portrait',
        },
      ],
    });
    expect(deleteRes.kind).toBe('committed');
    const rev3 = deleteRes.kind === 'committed' ? deleteRes.head_revision_id : asRevisionId(3);
    expect(await listPortraits('per_alice')).toEqual([]);
    expect(await listPortraits('per_clara')).toEqual([]);

    // 4. Restore re-inserts links
    const restoreRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:03:00Z',
      operations: [
        {
          action: 'restore',
          entity_type: 'media',
          entity_id: 'med_p1',
          expected_parent_revision_id: rev3,
          has_primary_source: true,
          before_json: null,
          after_json: updatedPortrait,
          summary: 'Restore portrait',
        },
      ],
    });
    expect(restoreRes.kind).toBe('committed');
    const rev4 = restoreRes.kind === 'committed' ? restoreRes.head_revision_id : asRevisionId(4);
    expect((await listPortraits('per_alice')).map((m) => m.id)).toEqual(['med_p1']);
    expect((await listPortraits('per_clara')).map((m) => m.id)).toEqual(['med_p1']);

    // 5. Revert back to basePortrait restores per_bob and removes per_clara
    const revertRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:04:00Z',
      operations: [
        {
          action: 'revert',
          entity_type: 'media',
          entity_id: 'med_p1',
          expected_parent_revision_id: rev4,
          reverted_revision_id: rev2,
          has_primary_source: true,
          before_json: updatedPortrait,
          after_json: basePortrait,
          summary: 'Revert portrait links',
        },
      ],
    });
    expect(revertRes.kind).toBe('committed');
    expect((await listPortraits('per_alice')).map((m) => m.id)).toEqual(['med_p1']);
    expect((await listPortraits('per_bob')).map((m) => m.id)).toEqual(['med_p1']);
    expect(await listPortraits('per_clara')).toEqual([]);
  });

  it('backfills pre-existing active portrait media idempotently with bounded batches', async () => {
    const db = (await mf.getD1Database('BACKFILL_DB')) as unknown as D1Database;
    for (const file of MIGRATION_FILES) {
      await applySqlFile(db, file);
    }
    const clock = new FixedClock('2026-12-10T12:00:00Z');
    const repo = createD1ArchiveRepository(db, { clock });

    // Seed pre-existing media rows directly (simulating rows present prior to migration 0018)
    for (const [id, payload] of [
      [
        'med_01',
        { id: 'med_01', kind: 'portrait', person_id: 'per_1', file: '/media/p1.jpg', caption: 'P1' },
      ],
      [
        'med_02',
        {
          id: 'med_02',
          kind: 'portrait',
          person_ids: ['per_1', 'per_2'],
          file: '/media/p2.jpg',
          caption: 'P2',
        },
      ],
      [
        'med_03',
        { id: 'med_03', kind: 'document', person_id: 'per_1', file: '/media/doc.pdf', caption: 'Doc' },
      ],
    ] as const) {
      await db
        .prepare(
          `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
           VALUES ('media', ?, NULL, ?, 1, 1, NULL, '2026-12-01T00:00:00Z')`
        )
        .bind(id, JSON.stringify(payload))
        .run();
    }

    // Before backfill completes, listPortraitMediaForPerson falls back safely to legacy query
    const preBackfill = await (repo.listPortraitMediaForPerson?.('per_1') ?? Promise.resolve([]));
    expect(preBackfill.map((m) => m.id)).toEqual(['med_01', 'med_02']);
    expect(getD1SchemaCapability(db, 'portraitMediaLinks')).toBeUndefined();

    // Run bounded backfill (1 row per batch) to verify cursor resumption
    let cursor: string | undefined;
    let complete = false;
    let totalEntities = 0;
    while (!complete) {
      const step = await backfillPortraitMediaLinks(db, {
        batchSize: 1,
        maxBatches: 1,
        ...(cursor ? { entityCursor: cursor } : {}),
        nowIso: clock.nowIso(),
      });
      complete = step.complete;
      cursor = step.nextEntityCursor;
      totalEntities += step.entitiesScanned;
    }
    expect(complete).toBe(true);
    expect(totalEntities).toBe(3);
    expect(getD1SchemaCapability(db, 'portraitMediaLinks')).toBe(true);

    // Idempotent re-run is an instant no-op
    const rerun = await backfillPortraitMediaLinks(db, { nowIso: clock.nowIso() });
    expect(rerun.complete).toBe(true);
    expect(rerun.entitiesScanned).toBe(0);
    expect(rerun.linksInserted).toBe(0);

    // Indexed lookup now returns exact active portrait media
    expect(
      (await (repo.listPortraitMediaForPerson?.('per_1') ?? Promise.resolve([]))).map((m) => m.id)
    ).toEqual(['med_01', 'med_02']);
    expect(
      (await (repo.listPortraitMediaForPerson?.('per_2') ?? Promise.resolve([]))).map((m) => m.id)
    ).toEqual(['med_02']);
  });

  it('degrades safely to the legacy query on pre-0018 databases without portrait_media_links', async () => {
    const db = (await mf.getD1Database('LEGACY_PRE_0018_DB')) as unknown as D1Database;
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (!sql.includes('portrait_media_links')) {
        await db.prepare(sql).run();
      }
    }
    const clock = new FixedClock('2026-12-10T12:00:00Z');
    const repo = createD1ArchiveRepository(db, { clock });

    // Writes succeed cleanly even without portrait_media_links table
    const commitRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_legacy_1',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_legacy_1',
            kind: 'portrait',
            person_id: 'per_legacy',
            file: '/media/legacy.jpg',
            caption: 'Legacy portrait',
          },
          summary: 'Add legacy portrait',
        },
      ],
    });
    expect(commitRes.kind).toBe('committed');

    // Reads degrade safely to legacy query
    const portraits = await (repo.listPortraitMediaForPerson?.('per_legacy') ?? Promise.resolve([]));
    expect(portraits.map((m) => m.id)).toEqual(['med_legacy_1']);
  });

  it('filters out stale portrait_media_links index rows that no longer match authoritative media data_json', async () => {
    const db = (await mf.getD1Database('LIFECYCLE_DB')) as unknown as D1Database;
    const clock = new FixedClock('2026-12-10T12:10:00Z');
    const repo = createD1ArchiveRepository(db, { clock });

    // Inject a synthetic stale index entry linking per_stale_person to med_p1 (which only belongs to per_alice & per_bob).
    await db
      .prepare('INSERT OR IGNORE INTO portrait_media_links (person_id, media_entity_id) VALUES (?, ?)')
      .bind('per_stale_person', 'med_p1')
      .run();

    const portraits = await (repo.listPortraitMediaForPerson?.('per_stale_person') ?? Promise.resolve([]));
    expect(portraits).toEqual([]);
  });

  it('persists entity_cursor_id across bounded backfillPortraitMediaLinks calls without passing entityCursor and converges to backfill_complete = 1', async () => {
    const db = (await mf.getD1Database('PERSISTED_CURSOR_DB')) as unknown as D1Database;
    for (const file of MIGRATION_FILES) {
      await applySqlFile(db, file);
    }
    const clock = new FixedClock('2026-12-10T13:00:00Z');
    const repo = createD1ArchiveRepository(db, { clock });

    const mediaRows = [
      { id: 'med_c01', kind: 'portrait', person_id: 'per_1', file: '/media/c01.jpg', caption: 'C1' },
      { id: 'med_c02', kind: 'portrait', person_id: 'per_1', file: '/media/c02.jpg', caption: 'C2' },
      { id: 'med_c03', kind: 'portrait', person_id: 'per_2', file: '/media/c03.jpg', caption: 'C3' },
      { id: 'med_c04', kind: 'document', person_id: 'per_1', file: '/media/c04.pdf', caption: 'Doc' },
      { id: 'med_c05', kind: 'portrait', person_id: 'per_1', file: '/media/c05.jpg', caption: 'C5' },
      { id: 'med_c06', kind: 'portrait', person_id: 'per_2', file: '/media/c06.jpg', caption: 'C6' },
    ];
    for (const payload of mediaRows) {
      await db
        .prepare(
          `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
           VALUES ('media', ?, NULL, ?, 10, 1, NULL, '2026-12-01T00:00:00Z')`
        )
        .bind(payload.id, JSON.stringify(payload))
        .run();
    }

    const observedCursors: Array<string | null> = [];
    let latest = { complete: false };
    let ticks = 0;
    while (!latest.complete && ticks < 10) {
      latest = await backfillPortraitMediaLinks(db, {
        batchSize: 2,
        maxBatches: 1,
        nowIso: clock.nowIso(),
      });
      const metaRow = await db
        .prepare('SELECT backfill_complete, entity_cursor_id FROM portrait_media_links_meta WHERE id = 1')
        .first<{ backfill_complete: number; entity_cursor_id: string | null }>();
      observedCursors.push(metaRow?.entity_cursor_id ?? null);
      ticks += 1;
    }

    expect(latest.complete).toBe(true);
    expect(ticks).toBe(4);
    expect(observedCursors).toEqual(['med_c02', 'med_c04', 'med_c06', null]);

    const finalMeta = await db
      .prepare(
        'SELECT backfilled_revision_id, backfill_complete, entity_cursor_id FROM portrait_media_links_meta WHERE id = 1'
      )
      .first<{
        backfilled_revision_id: number;
        backfill_complete: number;
        entity_cursor_id: string | null;
      }>();
    expect(finalMeta).toEqual({
      backfilled_revision_id: 10,
      backfill_complete: 1,
      entity_cursor_id: null,
    });
    expect(getD1SchemaCapability(db, 'portraitMediaLinks')).toBe(true);
    expect(
      (await (repo.listPortraitMediaForPerson?.('per_1') ?? Promise.resolve([]))).map((m) => m.id)
    ).toEqual(['med_c01', 'med_c02', 'med_c05']);
    expect(
      (await (repo.listPortraitMediaForPerson?.('per_2') ?? Promise.resolve([]))).map((m) => m.id)
    ).toEqual(['med_c03', 'med_c06']);
  });

  it('falls back cleanly during backfillPortraitMediaLinks on pre-0019 schemas without entity_cursor_id', async () => {
    const db = (await mf.getD1Database('PRE_0019_DB')) as unknown as D1Database;
    for (const file of MIGRATION_FILES.slice(0, -1)) {
      await applySqlFile(db, file);
    }
    await db
      .prepare(
        `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
         VALUES ('media', 'med_pre19', NULL, '{"id":"med_pre19","kind":"portrait","person_id":"per_pre19","file":"/media/pre19.jpg","caption":"Pre19"}', 5, 1, NULL, '2026-12-01T00:00:00Z')`
      )
      .run();

    const result = await backfillPortraitMediaLinks(db, { nowIso: '2026-12-10T13:05:00Z' });
    expect(result).toEqual({
      complete: true,
      backfilledRevisionId: 5,
      entitiesScanned: 1,
      linksInserted: 1,
    });
  });

  it('falls back cleanly when D1 wraps a pre-0019 missing entity_cursor_id error in Error.cause', async () => {
    const db = (await mf.getD1Database('PRE_0019_DB')) as unknown as D1Database;
    let injected = false;
    const wrappedDb: D1Database = {
      ...db,
      prepare(sql: string) {
        const stmt = db.prepare(sql);
        if (!injected && sql.includes('entity_cursor_id')) {
          return {
            ...stmt,
            bind: (...values: unknown[]) => stmt.bind(...values),
            first: async () => {
              injected = true;
              throw new Error('D1_ERROR', {
                cause: new Error(
                  'SQLITE_ERROR: table portrait_media_links_meta has no column named entity_cursor_id'
                ),
              });
            },
          };
        }
        return stmt;
      },
      batch: (statements) => db.batch(statements),
      exec: (sql) => db.exec(sql),
    };

    const result = await backfillPortraitMediaLinks(wrappedDb, { nowIso: '2026-12-10T13:06:00Z' });
    expect(injected).toBe(true);
    expect(result.complete).toBe(true);
  });
});
