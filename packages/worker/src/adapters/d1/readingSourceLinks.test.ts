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
import {
  backfillReadingSourceLinks,
  READING_SOURCE_LINKS_LOOKUP_SQL,
  READING_SOURCE_LINKS_MALFORMED_EVENT_SQL,
  READING_SOURCE_LINKS_MAPPED_EVENTS_SQL,
} from './readingSourceLinks.js';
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
  '0020_discussion_comments_author_created_index.sql',
  '0021_revisions_change_kind_index.sql',
  '0022_reading_source_links.sql',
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

function makeEventPayload(id: string, sourceIds: readonly string[], personId = 'per_alice') {
  return {
    id,
    title: `Event ${id}`,
    scope: 'family',
    event_kind: 'point_event',
    edtf_date: '1850-06-01',
    place_id: null,
    summary: '',
    participants: [{ person_id: personId, role: 'subject' }],
    sources: sourceIds.map((source_id) => ({ source_id, confidence: 'high' })),
  };
}

function makeMediaPayload(id: string, sourceId: string | null, personId = 'per_alice') {
  return {
    id,
    kind: 'portrait',
    person_id: personId,
    person_ids: [personId],
    file: `/media/${id}.jpg`,
    caption: `Media ${id}`,
    ...(sourceId !== null ? { source_id: sourceId } : {}),
  };
}

function makeNarrativePayload(id: string, sourceIds: readonly string[], personId = 'per_alice') {
  return {
    id,
    slug: id,
    title: `Narrative ${id}`,
    body_md: 'Archival biography.',
    subject_person_id: personId,
    person_ids: [personId],
    event_ids: [],
    place_ids: [],
    source_ids: [...sourceIds],
  };
}

describe('reading_source_links projection table (Miniflare D1)', () => {
  const mf = createMiniflareWorker({
    d1Databases: {
      MIGRATED_DB: 'test-reading-source-links-migrated',
      LIFECYCLE_DB: 'test-reading-source-links-lifecycle',
      MALFORMED_DB: 'test-reading-source-links-malformed',
      BACKFILL_DB: 'test-reading-source-links-backfill',
      LEGACY_PRE_0022_DB: 'test-reading-source-links-pre-0022',
    },
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('EXPLAIN QUERY PLAN across migrations 0001-0022 uses reading_source_links and entities indexes with zero scan of entities', async () => {
    const db = (await mf.getD1Database('MIGRATED_DB')) as unknown as D1Database;
    for (const file of MIGRATION_FILES) {
      await applySqlFile(db, file);
    }

    const lookupPlan = await db
      .prepare(`EXPLAIN QUERY PLAN ${READING_SOURCE_LINKS_LOOKUP_SQL}`)
      .bind('src_census_1850')
      .all<{ detail?: string }>();
    const lookupCombined = lookupPlan.results.map((row) => String(row.detail ?? '')).join('\n');
    expect(lookupCombined).toMatch(
      /SEARCH rsl USING (COVERING )?INDEX sqlite_autoindex_reading_source_links_1/i
    );
    expect(lookupCombined).toMatch(/SEARCH e USING INDEX sqlite_autoindex_entities_1/i);
    expect(lookupCombined).not.toMatch(/\bSCAN\b/i);

    const malformedPlan = await db
      .prepare(`EXPLAIN QUERY PLAN ${READING_SOURCE_LINKS_MALFORMED_EVENT_SQL}`)
      .all<{ detail?: string }>();
    const malformedCombined = malformedPlan.results.map((row) => String(row.detail ?? '')).join('\n');
    expect(malformedCombined).toMatch(
      /SEARCH rsl USING (COVERING )?INDEX sqlite_autoindex_reading_source_links_1/i
    );
    expect(malformedCombined).toMatch(/SEARCH e USING INDEX sqlite_autoindex_entities_1/i);
    expect(malformedCombined).not.toMatch(/\bSCAN\b/i);

    const mappedPlan = await db
      .prepare(`EXPLAIN QUERY PLAN ${READING_SOURCE_LINKS_MAPPED_EVENTS_SQL}`)
      .bind(JSON.stringify(['evt_1', 'evt_2']))
      .all<{ detail?: string }>();
    const mappedCombined = mappedPlan.results.map((row) => String(row.detail ?? '')).join('\n');
    expect(mappedCombined).toMatch(
      /SEARCH e USING INDEX (?:sqlite_autoindex_entities_1|idx_entities_active_type) \(entity_type=\? AND entity_id=\?\)/i
    );
    expect(mappedCombined).not.toMatch(/\bSCAN\s+e\b/i);
  });

  it('maintains reading_source_links atomically across create, update, delete, restore, and revert for event, media, and narrative', async () => {
    const db = (await mf.getD1Database('LIFECYCLE_DB')) as unknown as D1Database;
    await ensureD1SchemaBootstrapped(db);
    const clock = new FixedClock('2026-12-10T12:00:00Z');
    const repo = createD1ArchiveRepository(db, { clock });

    const loadLinked = (sourceId: string, mappedEventIds?: readonly string[]) => {
      if (!repo.loadReadingSourceLinkedEntities) {
        throw new Error('loadReadingSourceLinkedEntities not implemented');
      }
      return repo.loadReadingSourceLinkedEntities(sourceId, mappedEventIds);
    };

    const evt1 = makeEventPayload('evt_1', ['src_a', 'src_b']);
    const med1 = makeMediaPayload('med_1', 'src_a');
    const nar1 = makeNarrativePayload('nar_1', ['src_a', 'src_c']);
    const evtMappedOnly = makeEventPayload('evt_mapped', []);

    // 1. Create all entities
    const createRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_1',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: evt1,
          summary: 'Create event 1',
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_1',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: med1,
          summary: 'Create media 1',
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_1',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: nar1,
          summary: 'Create narrative 1',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_mapped',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: evtMappedOnly,
          summary: 'Create mapped-only event',
        },
      ],
    });
    expect(createRes.kind).toBe('committed');
    const revMap = new Map(
      createRes.kind === 'committed'
        ? createRes.revisions.map((r) => [`${r.entity_type}:${r.entity_id}`, asRevisionId(r.revision_id)])
        : []
    );

    const linkedA = await loadLinked('src_a', ['evt_mapped']);
    expect(linkedA.has_malformed_active_event).toBe(false);
    expect(linkedA.entities.map((e) => `${e.entity_type}:${e.entity_id}`)).toEqual([
      'event:evt_1',
      'event:evt_mapped',
      'media:med_1',
      'narrative:nar_1',
    ]);
    expect((await loadLinked('src_b')).entities.map((e) => e.entity_id)).toEqual(['evt_1']);
    expect((await loadLinked('src_c')).entities.map((e) => e.entity_id)).toEqual(['nar_1']);

    // 2. Update: unlink src_a from evt_1 and med_1, move nar_1 from src_c to src_d
    const evt1Updated = makeEventPayload('evt_1', ['src_b']);
    const med1Updated = makeMediaPayload('med_1', 'src_d');
    const nar1Updated = makeNarrativePayload('nar_1', ['src_a', 'src_d']);
    const updateRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:01:00Z',
      operations: [
        {
          action: 'update',
          entity_type: 'event',
          entity_id: 'evt_1',
          expected_parent_revision_id: revMap.get('event:evt_1') ?? asRevisionId(1),
          has_primary_source: true,
          before_json: evt1,
          after_json: evt1Updated,
          summary: 'Unlink src_a from evt_1',
        },
        {
          action: 'update',
          entity_type: 'media',
          entity_id: 'med_1',
          expected_parent_revision_id: revMap.get('media:med_1') ?? asRevisionId(2),
          has_primary_source: true,
          before_json: med1,
          after_json: med1Updated,
          summary: 'Move med_1 to src_d',
        },
        {
          action: 'update',
          entity_type: 'narrative',
          entity_id: 'nar_1',
          expected_parent_revision_id: revMap.get('narrative:nar_1') ?? asRevisionId(3),
          has_primary_source: true,
          before_json: nar1,
          after_json: nar1Updated,
          summary: 'Move nar_1 from src_c to src_d',
        },
      ],
    });
    expect(updateRes.kind).toBe('committed');
    const revMap2 = new Map(
      updateRes.kind === 'committed'
        ? updateRes.revisions.map((r) => [`${r.entity_type}:${r.entity_id}`, asRevisionId(r.revision_id)])
        : []
    );

    expect((await loadLinked('src_a')).entities.map((e) => e.entity_id)).toEqual(['nar_1']);
    expect((await loadLinked('src_c')).entities).toEqual([]);
    expect((await loadLinked('src_d')).entities.map((e) => `${e.entity_type}:${e.entity_id}`)).toEqual([
      'media:med_1',
      'narrative:nar_1',
    ]);

    // 3. Soft-delete nar_1
    const deleteRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:02:00Z',
      operations: [
        {
          action: 'delete',
          entity_type: 'narrative',
          entity_id: 'nar_1',
          expected_parent_revision_id: revMap2.get('narrative:nar_1') ?? asRevisionId(7),
          has_primary_source: true,
          before_json: nar1Updated,
          after_json: null,
          soft_delete: true,
          summary: 'Soft-delete nar_1',
        },
      ],
    });
    expect(deleteRes.kind).toBe('committed');
    const delRev = deleteRes.kind === 'committed' ? deleteRes.head_revision_id : asRevisionId(8);
    expect((await loadLinked('src_a')).entities).toEqual([]);
    expect((await loadLinked('src_d')).entities.map((e) => e.entity_id)).toEqual(['med_1']);

    // 4. Restore nar_1
    const restoreRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:03:00Z',
      operations: [
        {
          action: 'restore',
          entity_type: 'narrative',
          entity_id: 'nar_1',
          expected_parent_revision_id: delRev,
          has_primary_source: true,
          before_json: null,
          after_json: nar1Updated,
          summary: 'Restore nar_1',
        },
      ],
    });
    expect(restoreRes.kind).toBe('committed');
    expect((await loadLinked('src_a')).entities.map((e) => e.entity_id)).toEqual(['nar_1']);

    // 5. Revert evt_1 back to original evt1 (re-linking src_a)
    const revertRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:04:00Z',
      operations: [
        {
          action: 'revert',
          entity_type: 'event',
          entity_id: 'evt_1',
          expected_parent_revision_id: revMap2.get('event:evt_1') ?? asRevisionId(5),
          reverted_revision_id: revMap.get('event:evt_1') ?? asRevisionId(1),
          has_primary_source: true,
          before_json: evt1Updated,
          after_json: evt1,
          summary: 'Revert evt_1 to original',
        },
      ],
    });
    expect(revertRes.kind).toBe('committed');
    expect((await loadLinked('src_a')).entities.map((e) => `${e.entity_type}:${e.entity_id}`)).toEqual([
      'event:evt_1',
      'narrative:nar_1',
    ]);
  });

  it('tracks malformed active event rows fail-closed and clears when repaired or soft-deleted', async () => {
    const db = (await mf.getD1Database('MALFORMED_DB')) as unknown as D1Database;
    await ensureD1SchemaBootstrapped(db);
    const clock = new FixedClock('2026-12-10T12:00:00Z');
    const repo = createD1ArchiveRepository(db, { clock });

    const createBad = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_malformed',
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: { id: 'evt_malformed', bad_field: true },
          summary: 'Create malformed event',
        },
      ],
    });
    expect(createBad.kind).toBe('committed');
    const badRev = createBad.kind === 'committed' ? createBad.head_revision_id : asRevisionId(1);

    const checkBad = await repo.loadReadingSourceLinkedEntities?.('src_unrelated');
    expect(checkBad?.has_malformed_active_event).toBe(true);

    // Soft-deleting the malformed event clears the fail-closed flag
    const delBad = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:01:00Z',
      operations: [
        {
          action: 'delete',
          entity_type: 'event',
          entity_id: 'evt_malformed',
          expected_parent_revision_id: badRev,
          has_primary_source: false,
          before_json: { id: 'evt_malformed', bad_field: true },
          after_json: null,
          soft_delete: true,
          summary: 'Soft-delete malformed event',
        },
      ],
    });
    expect(delBad.kind).toBe('committed');
    const checkAfterDelete = await repo.loadReadingSourceLinkedEntities?.('src_unrelated');
    expect(checkAfterDelete?.has_malformed_active_event).toBe(false);
  });

  it('falls back safely while backfill_complete = 0 and converges via cursor-resumable backfillReadingSourceLinks', async () => {
    const db = (await mf.getD1Database('BACKFILL_DB')) as unknown as D1Database;
    for (const file of MIGRATION_FILES) {
      await applySqlFile(db, file);
    }

    // Seed pre-existing active rows directly into entities (simulating upgrade to 0022)
    await db
      .prepare(
        `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .bind(
        'event',
        'evt_bf_1',
        null,
        JSON.stringify(makeEventPayload('evt_bf_1', ['src_bf'])),
        1,
        1,
        '2026-12-10T00:00:00Z'
      )
      .run();
    await db
      .prepare(
        `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .bind(
        'media',
        'med_bf_1',
        null,
        JSON.stringify(makeMediaPayload('med_bf_1', 'src_bf')),
        2,
        1,
        '2026-12-10T00:00:00Z'
      )
      .run();
    await db
      .prepare(
        `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .bind(
        'narrative',
        'nar_bf_1',
        'nar_bf_1',
        JSON.stringify(makeNarrativePayload('nar_bf_1', ['src_bf'])),
        3,
        1,
        '2026-12-10T00:00:00Z'
      )
      .run();

    const clock = new FixedClock('2026-12-10T13:00:00Z');
    const repo = createD1ArchiveRepository(db, { clock });

    // Before backfill completes, fallback returns all 3 rows accurately
    const preBackfill = await repo.loadReadingSourceLinkedEntities?.('src_bf');
    expect(preBackfill?.entities.map((e) => `${e.entity_type}:${e.entity_id}`)).toEqual([
      'event:evt_bf_1',
      'media:med_bf_1',
      'narrative:nar_bf_1',
    ]);
    expect(getD1SchemaCapability(db, 'readingSourceLinks')).toBeUndefined();

    // Run bounded backfill (1 row per batch) without passing entityCursor to test persisted cursor resumption
    let latest = await backfillReadingSourceLinks(db, {
      batchSize: 1,
      maxBatches: 1,
      nowIso: clock.nowIso(),
    });
    expect(latest.complete).toBe(false);
    expect(latest.nextEntityCursor).toEqual({ entityType: 'event', entityId: 'evt_bf_1' });

    let steps = 1;
    while (!latest.complete && steps < 10) {
      latest = await backfillReadingSourceLinks(db, {
        batchSize: 1,
        maxBatches: 1,
        nowIso: clock.nowIso(),
      });
      steps += 1;
    }
    expect(latest.complete).toBe(true);
    expect(getD1SchemaCapability(db, 'readingSourceLinks')).toBe(true);

    // Idempotent re-run scans 0 rows
    const rerun = await backfillReadingSourceLinks(db, { nowIso: clock.nowIso() });
    expect(rerun).toEqual({
      complete: true,
      backfilledRevisionId: 3,
      entitiesScanned: 0,
      linksInserted: 0,
    });

    // Indexed lookup returns the exact same 3 rows
    const postBackfill = await repo.loadReadingSourceLinkedEntities?.('src_bf');
    expect(postBackfill?.entities.map((e) => `${e.entity_type}:${e.entity_id}`)).toEqual([
      'event:evt_bf_1',
      'media:med_bf_1',
      'narrative:nar_bf_1',
    ]);
  });

  it('degrades safely on pre-0022 databases missing reading_source_links tables', async () => {
    const db = (await mf.getD1Database('LEGACY_PRE_0022_DB')) as unknown as D1Database;
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (!sql.includes('reading_source_links')) {
        await db.prepare(sql).run();
      }
    }
    const clock = new FixedClock('2026-12-10T14:00:00Z');
    const repo = createD1ArchiveRepository(db, { clock });

    const createRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_legacy',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: makeEventPayload('evt_legacy', ['src_legacy']),
          summary: 'Create legacy event',
        },
      ],
    });
    expect(createRes.kind).toBe('committed');
    expect(getD1SchemaCapability(db, 'readingSourceLinksTable')).toBe(false);

    const linked = await repo.loadReadingSourceLinkedEntities?.('src_legacy');
    expect(linked?.entities.map((e) => e.entity_id)).toEqual(['evt_legacy']);
    expect(linked?.has_malformed_active_event).toBe(false);
  });
});
