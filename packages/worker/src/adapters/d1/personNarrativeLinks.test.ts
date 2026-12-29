import { asRevisionId } from '@kinloom/core';
import { FixedClock } from '@kinloom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { createMiniflareWorker } from '../../testing/createMiniflareWorker.js';
import type { D1Database } from '../../types.js';
import { createD1ArchiveRepository } from '../d1Repository.js';
import {
  CORE_BOOTSTRAP_STATEMENTS,
  ensureD1SchemaBootstrapped,
  ensurePersonNarrativeLinksSchema,
} from './autoBootstrap.js';
import { backfillPersonNarrativeLinks, PERSON_NARRATIVE_LINKS_LOOKUP_SQL } from './personNarrativeLinks.js';
import { getD1SchemaCapability } from './schemaCapabilities.js';

const AUTHOR = {
  author_id: 'steward@example.org',
  author_name: 'Steward',
  author_type: 'human' as const,
};

function makeNarrativePayload(
  id: string,
  subjectPersonId: unknown,
  personIds: unknown,
  extra?: Record<string, unknown>
) {
  return {
    id,
    slug: id,
    title: `Narrative ${id}`,
    subject_person_id: subjectPersonId,
    person_ids: personIds,
    event_ids: ['evt_1'],
    place_ids: [],
    source_ids: [],
    body_md: 'Archival biography prose omitted by metadata lookup.',
    ...extra,
  };
}

describe('person_narrative_links projection table (Miniflare D1)', () => {
  const mf = createMiniflareWorker({
    d1Databases: {
      EXPLAIN_DB: 'test-person-narrative-links-explain',
      LIFECYCLE_DB: 'test-person-narrative-links-lifecycle',
      BACKFILL_DB: 'test-person-narrative-links-backfill',
      PERSISTED_CURSOR_DB: 'test-person-narrative-links-persisted-cursor',
      LEGACY_NO_TABLE_DB: 'test-person-narrative-links-legacy-no-table',
    },
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('EXPLAIN QUERY PLAN uses person_narrative_links covering PK and entities PK with zero scan or temp sort', async () => {
    const db = (await mf.getD1Database('EXPLAIN_DB')) as unknown as D1Database;
    await ensureD1SchemaBootstrapped(db);

    const planRes = await db
      .prepare(`EXPLAIN QUERY PLAN ${PERSON_NARRATIVE_LINKS_LOOKUP_SQL}`)
      .bind('per_target')
      .all<{ detail?: string }>();
    const combined = planRes.results.map((row) => String(row.detail ?? '')).join('\n');

    expect(combined).toMatch(
      /SEARCH pnl USING (COVERING )?INDEX sqlite_autoindex_person_narrative_links_1 \(person_id=\?\)/i
    );
    expect(combined).toMatch(
      /SEARCH e USING INDEX sqlite_autoindex_entities_1 \(entity_type=\? AND entity_id=\?\)/i
    );
    expect(combined).not.toMatch(/\bSCAN\b/i);
    expect(combined).not.toMatch(/TEMP B-TREE/i);
  });

  it('maintains person_narrative_links atomically across create, update, soft-delete, restore, revert, and edge payloads', async () => {
    const db = (await mf.getD1Database('LIFECYCLE_DB')) as unknown as D1Database;
    await ensureD1SchemaBootstrapped(db);
    const clock = new FixedClock('2026-12-10T12:00:00Z');
    const repo = createD1ArchiveRepository(db, { clock });

    const listLinked = (personId: string) => {
      if (!repo.listLinkedNarrativesForPerson) {
        throw new Error('listLinkedNarrativesForPerson not implemented');
      }
      return repo.listLinkedNarrativesForPerson(personId);
    };

    const nar1 = makeNarrativePayload('nar_1', '  per_alice\t', ['per_bob', 42, true], {
      living_redacted: 1,
    });
    const nar2 = makeNarrativePayload('nar_2', 999, ['  per_alice  ', 'per_clara'], {
      living_redacted: true,
    });
    const narPrefix = makeNarrativePayload('nar_prefix', 'per_alice_2', ['per_alice10']);

    const createRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_1',
          slug: 'nar-1',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: nar1,
          summary: 'Create narrative 1',
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_2',
          slug: 'nar-2',
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: nar2,
          summary: 'Create narrative 2',
        },
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_prefix',
          slug: 'nar-prefix',
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: narPrefix,
          summary: 'Create prefix-collision narrative',
        },
      ],
    });
    expect(createRes.kind).toBe('committed');
    const nar1Rev1 = asRevisionId(
      createRes.kind === 'committed'
        ? (createRes.revisions.find((r) => r.entity_id === 'nar_1')?.revision_id ?? 1)
        : 1
    );

    const aliceAfterCreate = await listLinked('per_alice');
    expect(aliceAfterCreate.map((r) => r.entity_id)).toEqual(['nar_1', 'nar_2']);
    expect(aliceAfterCreate.find((r) => r.entity_id === 'nar_1')?.living_redacted).toBe(false);
    expect(aliceAfterCreate.find((r) => r.entity_id === 'nar_2')?.living_redacted).toBe(true);
    expect(aliceAfterCreate.find((r) => r.entity_id === 'nar_2')?.person_ids).toEqual([
      '  per_alice  ',
      'per_clara',
    ]);
    expect((await listLinked('per_bob')).map((r) => r.entity_id)).toEqual(['nar_1']);
    expect((await listLinked('per_clara')).map((r) => r.entity_id)).toEqual(['nar_2']);
    expect(getD1SchemaCapability(db, 'personNarrativeLinks')).toBe(true);

    // Update nar_1: remove per_bob, add per_diana
    const nar1Updated = makeNarrativePayload('nar_1', 'per_alice', ['per_diana']);
    const updateRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:01:00Z',
      operations: [
        {
          action: 'update',
          entity_type: 'narrative',
          entity_id: 'nar_1',
          slug: 'nar-1',
          expected_parent_revision_id: nar1Rev1,
          has_primary_source: true,
          before_json: nar1,
          after_json: nar1Updated,
          summary: 'Update nar_1 links',
        },
      ],
    });
    expect(updateRes.kind).toBe('committed');
    const nar1Rev2 = updateRes.kind === 'committed' ? updateRes.head_revision_id : asRevisionId(4);
    expect((await listLinked('per_bob')).map((r) => r.entity_id)).toEqual([]);
    expect((await listLinked('per_diana')).map((r) => r.entity_id)).toEqual(['nar_1']);
    expect((await listLinked('per_alice')).map((r) => r.entity_id)).toEqual(['nar_1', 'nar_2']);

    // Soft-delete nar_1
    const deleteRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:02:00Z',
      operations: [
        {
          action: 'delete',
          entity_type: 'narrative',
          entity_id: 'nar_1',
          expected_parent_revision_id: nar1Rev2,
          has_primary_source: true,
          soft_delete: true,
          before_json: nar1Updated,
          after_json: null,
          summary: 'Soft-delete nar_1',
        },
      ],
    });
    expect(deleteRes.kind).toBe('committed');
    const nar1Rev3 = deleteRes.kind === 'committed' ? deleteRes.head_revision_id : asRevisionId(5);
    expect((await listLinked('per_alice')).map((r) => r.entity_id)).toEqual(['nar_2']);
    expect((await listLinked('per_diana')).map((r) => r.entity_id)).toEqual([]);

    // Restore nar_1
    const restoreRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:03:00Z',
      operations: [
        {
          action: 'restore',
          entity_type: 'narrative',
          entity_id: 'nar_1',
          slug: 'nar-1',
          expected_parent_revision_id: nar1Rev3,
          has_primary_source: true,
          before_json: null,
          after_json: nar1Updated,
          summary: 'Restore nar_1',
        },
      ],
    });
    expect(restoreRes.kind).toBe('committed');
    const nar1Rev4 = restoreRes.kind === 'committed' ? restoreRes.head_revision_id : asRevisionId(6);
    expect((await listLinked('per_diana')).map((r) => r.entity_id)).toEqual(['nar_1']);

    // Revert nar_1 back to original nar1 (links per_bob again, unlinks per_diana)
    const revertRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: '2026-12-10T12:04:00Z',
      operations: [
        {
          action: 'revert',
          entity_type: 'narrative',
          entity_id: 'nar_1',
          slug: 'nar-1',
          expected_parent_revision_id: nar1Rev4,
          reverted_revision_id: nar1Rev1,
          has_primary_source: true,
          before_json: nar1Updated,
          after_json: nar1,
          summary: 'Revert nar_1',
        },
      ],
    });
    expect(revertRes.kind).toBe('committed');
    expect((await listLinked('per_diana')).map((r) => r.entity_id)).toEqual([]);
    expect((await listLinked('per_bob')).map((r) => r.entity_id)).toEqual(['nar_1']);

    // Stale index row pointing to a narrative whose authoritative JSON no longer mentions per_stale is filtered out
    await db
      .prepare('INSERT OR IGNORE INTO person_narrative_links (person_id, narrative_entity_id) VALUES (?, ?)')
      .bind('per_stale', 'nar_1')
      .run();
    expect(await listLinked('per_stale')).toEqual([]);
  });

  it('falls back safely while backfill_complete = 0 and converges via cursor-resumable backfillPersonNarrativeLinks', async () => {
    const db = (await mf.getD1Database('BACKFILL_DB')) as unknown as D1Database;
    // Provision pre-projection tables only (without person_narrative_links)
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (!sql.includes('person_narrative_links')) {
        await db.prepare(sql).run();
      }
    }

    // Seed 5 active narratives and 1 soft-deleted narrative before upgrade
    for (let i = 1; i <= 5; i += 1) {
      const id = `nar_pre_${i}`;
      const payload = makeNarrativePayload(id, i <= 3 ? 'per_target' : 'per_other', [
        ...(i === 4 ? ['  per_target  '] : []),
        `per_extra_${i}`,
      ]);
      await db
        .prepare(
          `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
           VALUES ('narrative', ?, ?, ?, ?, 0, NULL, '2026-12-10T12:00:00Z')`
        )
        .bind(id, id, JSON.stringify(payload), i)
        .run();
    }
    await db
      .prepare(
        `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
         VALUES ('narrative', 'nar_pre_del', 'nar-pre-del', ?, 6, 0, '2026-12-10T12:05:00Z', '2026-12-10T12:05:00Z')`
      )
      .bind(JSON.stringify(makeNarrativePayload('nar_pre_del', 'per_target', ['per_target'])))
      .run();

    // Upgrading via ensurePersonNarrativeLinksSchema sees existing active narratives -> backfill_complete = 0
    expect(await ensurePersonNarrativeLinksSchema(db)).toBe(true);
    const metaBefore = await db
      .prepare('SELECT backfill_complete, entity_cursor_id FROM person_narrative_links_meta WHERE id = 1')
      .first<{ backfill_complete: number; entity_cursor_id: string | null }>();
    expect(metaBefore).toEqual({ backfill_complete: 0, entity_cursor_id: null });

    const clock = new FixedClock('2026-12-10T12:10:00Z');
    const repo = createD1ArchiveRepository(db, { clock });
    // Before backfill completes, reads fall back to legacy SQL and still return all 4 active linked narratives
    const beforeRows = await repo.listLinkedNarrativesForPerson?.('per_target');
    expect(beforeRows?.map((r) => r.entity_id)).toEqual(['nar_pre_1', 'nar_pre_2', 'nar_pre_3', 'nar_pre_4']);
    expect(getD1SchemaCapability(db, 'personNarrativeLinks')).toBeUndefined();

    // Bounded resumable backfill (batchSize: 2, maxBatches: 1) converges cleanly across calls
    let step = await backfillPersonNarrativeLinks(db, {
      batchSize: 2,
      maxBatches: 1,
      nowIso: clock.nowIso(),
    });
    expect(step.complete).toBe(false);
    expect(step.entitiesScanned).toBe(2);
    expect(step.nextEntityCursor).toBe('nar_pre_2');

    let guard = 0;
    while (!step.complete && guard < 10) {
      step = await backfillPersonNarrativeLinks(db, {
        batchSize: 2,
        maxBatches: 1,
        nowIso: clock.nowIso(),
      });
      guard += 1;
    }
    expect(step.complete).toBe(true);
    expect(step.backfilledRevisionId).toBe(5);
    expect(getD1SchemaCapability(db, 'personNarrativeLinks')).toBe(true);

    // Idempotent re-run scans 0 rows
    const rerun = await backfillPersonNarrativeLinks(db, { nowIso: clock.nowIso() });
    expect(rerun).toEqual({
      complete: true,
      backfilledRevisionId: 5,
      entitiesScanned: 0,
      linksInserted: 0,
    });

    // Indexed lookup now returns exact parity and excludes soft-deleted nar_pre_del
    const afterRows = await repo.listLinkedNarrativesForPerson?.('per_target');
    expect(afterRows?.map((r) => r.entity_id)).toEqual(['nar_pre_1', 'nar_pre_2', 'nar_pre_3', 'nar_pre_4']);
  });

  it('persists entity_cursor_id across bounded calls without passing entityCursor', async () => {
    const db = (await mf.getD1Database('PERSISTED_CURSOR_DB')) as unknown as D1Database;
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (!sql.includes('person_narrative_links')) {
        await db.prepare(sql).run();
      }
    }
    for (let i = 1; i <= 4; i += 1) {
      const id = `nar_cur_${i}`;
      await db
        .prepare(
          `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
           VALUES ('narrative', ?, ?, ?, ?, 0, NULL, '2026-12-10T12:00:00Z')`
        )
        .bind(id, id, JSON.stringify(makeNarrativePayload(id, 'per_cursor', [])), i)
        .run();
    }
    await ensurePersonNarrativeLinksSchema(db);

    const p1 = await backfillPersonNarrativeLinks(db, {
      batchSize: 2,
      maxBatches: 1,
      nowIso: '2026-12-10T12:15:00Z',
    });
    expect(p1.complete).toBe(false);
    const metaMid = await db
      .prepare('SELECT backfill_complete, entity_cursor_id FROM person_narrative_links_meta WHERE id = 1')
      .first<{ backfill_complete: number; entity_cursor_id: string | null }>();
    expect(metaMid).toEqual({ backfill_complete: 0, entity_cursor_id: 'nar_cur_2' });

    const p2 = await backfillPersonNarrativeLinks(db, {
      batchSize: 2,
      maxBatches: 2,
      nowIso: '2026-12-10T12:16:00Z',
    });
    expect(p2.complete).toBe(true);
    const metaDone = await db
      .prepare('SELECT backfill_complete, entity_cursor_id FROM person_narrative_links_meta WHERE id = 1')
      .first<{ backfill_complete: number; entity_cursor_id: string | null }>();
    expect(metaDone).toEqual({ backfill_complete: 1, entity_cursor_id: null });
  });

  it('keeps reads and writes working cleanly on legacy DBs missing person_narrative_links tables', async () => {
    const db = (await mf.getD1Database('LEGACY_NO_TABLE_DB')) as unknown as D1Database;
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      if (!sql.includes('person_narrative_links')) {
        await db.prepare(sql).run();
      }
    }

    const clock = new FixedClock('2026-12-10T13:00:00Z');
    const repo = createD1ArchiveRepository(db, { clock });
    const commitRes = await repo.commitAtomicMutations({
      batch_id: null,
      author: AUTHOR,
      nowIso: clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'narrative',
          entity_id: 'nar_legacy_1',
          slug: 'nar-legacy-1',
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: makeNarrativePayload('nar_legacy_1', 'per_legacy', []),
          summary: 'Legacy narrative write without projection table',
        },
      ],
    });
    expect(commitRes.kind).toBe('committed');
    expect(getD1SchemaCapability(db, 'personNarrativeLinksTable')).toBe(false);

    const rows = await repo.listLinkedNarrativesForPerson?.('per_legacy');
    expect(rows?.map((r) => r.entity_id)).toEqual(['nar_legacy_1']);
  });
});
