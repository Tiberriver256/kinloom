import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asRevisionId, toEntityPayload } from '@kinloom/core';
import { FixedClock } from '@kinloom/server';
import { createSyntheticEvent, createSyntheticHistoricalPerson } from '@kinloom/server/testing';
import { Miniflare } from 'miniflare';
import { describe, expect, it } from 'vitest';
import type { D1Database } from '../../types.js';
import { createD1ArchiveRepository } from '../d1Repository.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const INITIAL_MIGRATION_SQL = readFileSync(resolve(THIS_DIR, '../../../migrations/0001_initial.sql'), 'utf8');
const STEWARD_REVIEWS_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../../../migrations/0007_steward_reviews.sql'),
  'utf8'
);
const REVISION_BATCHES_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../../../migrations/0011_revision_batches.sql'),
  'utf8'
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

describe('D1EntityReadStore.isMediaUrlLinkedToLivingPerson', () => {
  it('detects active media, soft-deleted media, historical person.portrait_url, and event-linked living media', async () => {
    const mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'living-media-privacy-db' },
    });

    try {
      const rawDb = (await mf.getD1Database('DB')) as unknown as D1Database;
      let batchCalls = 0;
      const db: D1Database = {
        prepare: (query) => rawDb.prepare(query),
        batch: async (statements) => {
          batchCalls += 1;
          return rawDb.batch(statements);
        },
        exec: (query) => rawDb.exec(query),
      };
      await applySqlScript(db, INITIAL_MIGRATION_SQL);
      await applySqlScript(db, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(db, REVISION_BATCHES_MIGRATION_SQL);

      const clock = new FixedClock('2026-06-01T12:00:00.000Z');
      const repo = createD1ArchiveRepository(db, { clock });
      const author = {
        author_id: 'alex@example.com',
        author_name: 'Alex Garcia',
        author_type: 'human' as const,
      };

      const pCorr = createSyntheticHistoricalPerson({
        id: 'p_d1_corr',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        birth_edtf: '1990-06-15',
        death_edtf: '2020-01-01',
        is_living: false,
        portrait_url: '/media/d1-historical-portrait.png',
      });
      const pDec = createSyntheticHistoricalPerson({
        id: 'p_d1_dec',
        slug: 'zhang-wei',
        full_name: 'Zhang Wei',
        birth_edtf: '1885-05-05',
        death_edtf: '1960-05-05',
        is_living: false,
      });
      const evt = createSyntheticEvent({
        id: 'evt_d1_corr',
        title: 'Reunion',
        participants: [{ person_id: pCorr.id, role: 'principal' }],
      });

      const commit1 = await repo.commitAtomicMutations({
        batch_id: null,
        author,
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: pCorr.id,
            slug: pCorr.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create p_d1_corr with historical portrait',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(pCorr),
          },
          {
            entity_type: 'person',
            entity_id: pDec.id,
            slug: pDec.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create p_d1_dec',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(pDec),
          },
          {
            entity_type: 'event',
            entity_id: evt.id,
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create event with p_d1_corr',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(evt),
          },
          {
            entity_type: 'media',
            entity_id: 'med_d1_active',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create active media for p_d1_corr',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_d1_active',
              kind: 'portrait',
              person_id: pCorr.id,
              file: '/media/d1-active.png',
              caption: 'Active portrait',
            },
          },
          {
            entity_type: 'media',
            entity_id: 'med_d1_deleted',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create media to soft-delete for p_d1_corr',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_d1_deleted',
              kind: 'portrait',
              person_id: pCorr.id,
              file: '/media/d1-soft-deleted.png',
              caption: 'Soft-deleted photo',
            },
          },
          {
            entity_type: 'media',
            entity_id: 'med_d1_event',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create event-linked media',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_d1_event',
              kind: 'portrait',
              event_id: evt.id,
              file: '/media/d1-event.png',
              caption: 'Event photo',
            },
          },
          {
            entity_type: 'media',
            entity_id: 'med_d1_dec',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create deceased-only media',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_d1_dec',
              kind: 'portrait',
              person_id: pDec.id,
              file: '/media/d1-deceased.png',
              caption: 'Deceased portrait',
            },
          },
        ],
      });
      expect(commit1.kind).toBe('committed');
      if (commit1.kind !== 'committed') {
        throw new Error('Expected committed');
      }
      const pCorrRevId = commit1.revisions.find((r) => r.entity_id === pCorr.id)!.revision_id;
      const deletedMediaRevId = commit1.revisions.find((r) => r.entity_id === 'med_d1_deleted')!.revision_id;

      // Soft-delete med_d1_deleted and update p_d1_corr to living (stripping portrait_url on active row)
      const commit2 = await repo.commitAtomicMutations({
        batch_id: null,
        author,
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'media',
            entity_id: 'med_d1_deleted',
            slug: null,
            action: 'delete',
            expected_parent_revision_id: asRevisionId(deletedMediaRevId),
            summary: 'Soft-delete med_d1_deleted',
            has_primary_source: true,
            before_json: {
              id: 'med_d1_deleted',
              kind: 'portrait',
              person_id: pCorr.id,
              file: '/media/d1-soft-deleted.png',
              caption: 'Soft-deleted photo',
            },
            after_json: null,
          },
          {
            entity_type: 'person',
            entity_id: pCorr.id,
            slug: pCorr.slug,
            action: 'update',
            expected_parent_revision_id: asRevisionId(pCorrRevId),
            summary: 'Mark p_d1_corr living and strip portrait_url',
            has_primary_source: true,
            before_json: toEntityPayload(pCorr),
            after_json: toEntityPayload({
              ...pCorr,
              death_edtf: '',
              is_living: true,
              portrait_url: null,
            }),
          },
        ],
      });
      expect(commit2.kind).toBe('committed');

      const livingIds = await repo.getLivingPersonIds();
      expect(livingIds.has(pCorr.id)).toBe(true);
      expect(livingIds.has(pDec.id)).toBe(false);

      // Reset counter to verify head-revision caching avoids rescanning D1 on repeated reads.
      batchCalls = 0;

      // First lookup populates the head-revision-keyed living-media URL cache.
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/d1-active.png', livingIds)).toBe(true);
      const batchCallsAfterWarmup = batchCalls;
      expect(batchCallsAfterWarmup).toBeGreaterThan(0);

      // Subsequent lookups at the same head_revision_id must hit cache with zero db.batch scans.
      expect(await repo.isMediaUrlLinkedToLivingPerson!('media/d1-active.png', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('d1-active.png', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/d1-soft-deleted.png', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/d1-historical-portrait.png', livingIds)).toBe(
        true
      );
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/d1-event.png', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/d1-deceased.png', livingIds)).toBe(false);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/d1-active.png', new Set())).toBe(false);
      expect(batchCalls).toBe(batchCallsAfterWarmup);

      // Commit a new revision with relative media keys and a /sources/ path; cache must invalidate.
      const commit3 = await repo.commitAtomicMutations({
        batch_id: null,
        author,
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'media',
            entity_id: 'med_d1_rel',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create living media with relative key and sources/ thumb',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_d1_rel',
              kind: 'document_scan',
              person_id: pCorr.id,
              file: 'media/d1-relative.png',
              thumb_file: 'sources/d1-living-scan.pdf',
              caption: 'Relative living media',
            },
          },
        ],
      });
      expect(commit3.kind).toBe('committed');

      const batchCallsBeforeInvalidatedLookup = batchCalls;
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/d1-relative.png', livingIds)).toBe(true);
      expect(batchCalls).toBeGreaterThan(batchCallsBeforeInvalidatedLookup);
      const batchCallsAfterRebuild = batchCalls;
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/sources/d1-living-scan.pdf', livingIds)).toBe(true);
      expect(batchCalls).toBe(batchCallsAfterRebuild);
    } finally {
      await mf.dispose();
    }
  });

  it('detects active, soft-deleted, revision-only, and malformed event photo_url and sources[].scan_url while allowing deceased-only events', async () => {
    const mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'living-event-media-privacy-db' },
    });

    try {
      const rawDb = (await mf.getD1Database('DB')) as unknown as D1Database;
      let batchCalls = 0;
      const db: D1Database = {
        prepare: (query) => rawDb.prepare(query),
        batch: async (statements) => {
          batchCalls += 1;
          return rawDb.batch(statements);
        },
        exec: (query) => rawDb.exec(query),
      };
      await applySqlScript(db, INITIAL_MIGRATION_SQL);
      await applySqlScript(db, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(db, REVISION_BATCHES_MIGRATION_SQL);

      const clock = new FixedClock('2026-06-01T12:00:00.000Z');
      const repo = createD1ArchiveRepository(db, { clock });
      const author = {
        author_id: 'alex@example.com',
        author_name: 'Alex Garcia',
        author_type: 'human' as const,
      };

      const pTargetInitial = createSyntheticHistoricalPerson({
        id: 'p_living_target',
        slug: 'sidney-event-target',
        full_name: 'Sidney Jones',
        birth_edtf: '1990-06-15',
        death_edtf: '2020-01-01',
        is_living: false,
      });
      const pDec = createSyntheticHistoricalPerson({
        id: 'p_dec_event',
        slug: 'zhang-event-dec',
        full_name: 'Zhang Wei',
        birth_edtf: '1885-05-05',
        death_edtf: '1960-05-05',
        is_living: false,
      });

      const evtActive = createSyntheticEvent({
        id: 'evt_living_reunion',
        title: 'Reunion',
        participants: [{ person_id: pTargetInitial.id, role: 'principal' }],
        photo_url: '/media/living-event-canary.png',
        sources: [
          { source_id: 'src_living_1', confidence: 'high', scan_url: '/sources/living-scan-canary.png' },
        ],
      });
      const evtDeleted = createSyntheticEvent({
        id: 'evt_living_deleted',
        title: 'Deleted Reunion',
        participants: [{ person_id: pTargetInitial.id, role: 'principal' }],
        photo_url: 'media/deleted-event-photo.png',
        sources: [
          { source_id: 'src_living_2', confidence: 'high', scan_url: 'sources/deleted-event-scan.png' },
        ],
      });
      const evtRevOnly = createSyntheticEvent({
        id: 'evt_living_rev_only',
        title: 'Edited Reunion',
        participants: [{ person_id: pTargetInitial.id, role: 'principal' }],
        photo_url: 'rev-only-event-photo.png',
        sources: [
          { source_id: 'src_living_3', confidence: 'high', scan_url: '/sources/rev-only-event-scan.png' },
        ],
      });
      const evtDeceased = createSyntheticEvent({
        id: 'evt_deceased_only',
        title: 'Historical Census',
        participants: [{ person_id: pDec.id, role: 'principal' }],
        photo_url: '/media/deceased-event-photo.png',
        sources: [
          { source_id: 'src_dec_1', confidence: 'high', scan_url: '/sources/deceased-event-scan.png' },
        ],
      });

      const commit1 = await repo.commitAtomicMutations({
        batch_id: null,
        author,
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: pTargetInitial.id,
            slug: pTargetInitial.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed person initially marked deceased',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(pTargetInitial),
          },
          {
            entity_type: 'person',
            entity_id: pDec.id,
            slug: pDec.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed deceased person',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(pDec),
          },
          {
            entity_type: 'event',
            entity_id: evtActive.id,
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed active event with photo_url and scan_url',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(evtActive),
          },
          {
            entity_type: 'event',
            entity_id: evtDeleted.id,
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed event to soft-delete',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(evtDeleted),
          },
          {
            entity_type: 'event',
            entity_id: evtRevOnly.id,
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed event whose URLs will be cleared',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(evtRevOnly),
          },
          {
            entity_type: 'event',
            entity_id: evtDeceased.id,
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed deceased-only event',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(evtDeceased),
          },
        ],
      });
      expect(commit1.kind).toBe('committed');
      if (commit1.kind !== 'committed') {
        throw new Error('Expected committed');
      }
      const pTargetRev = commit1.revisions.find((r) => r.entity_id === pTargetInitial.id);
      const evtDeletedRev = commit1.revisions.find((r) => r.entity_id === evtDeleted.id);
      const evtRevOnlyRev = commit1.revisions.find((r) => r.entity_id === evtRevOnly.id);
      if (!pTargetRev || !evtDeletedRev || !evtRevOnlyRev) {
        throw new Error('Expected seeded revisions');
      }

      const commit2 = await repo.commitAtomicMutations({
        batch_id: null,
        author,
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: pTargetInitial.id,
            slug: pTargetInitial.slug,
            action: 'update',
            expected_parent_revision_id: asRevisionId(pTargetRev.revision_id),
            summary: 'Correct person status to living',
            has_primary_source: true,
            before_json: toEntityPayload(pTargetInitial),
            after_json: toEntityPayload({ ...pTargetInitial, death_edtf: '', is_living: true }),
          },
          {
            entity_type: 'event',
            entity_id: evtDeleted.id,
            slug: null,
            action: 'delete',
            expected_parent_revision_id: asRevisionId(evtDeletedRev.revision_id),
            summary: 'Soft-delete living event',
            has_primary_source: true,
            before_json: toEntityPayload(evtDeleted),
            after_json: null,
          },
          {
            entity_type: 'event',
            entity_id: evtRevOnly.id,
            slug: null,
            action: 'update',
            expected_parent_revision_id: asRevisionId(evtRevOnlyRev.revision_id),
            summary: 'Clear event photo_url and scan_url on active row',
            has_primary_source: true,
            before_json: toEntityPayload(evtRevOnly),
            after_json: toEntityPayload({
              ...evtRevOnly,
              photo_url: null,
              sources: [{ source_id: 'src_living_3', confidence: 'high', scan_url: null }],
            }),
          },
        ],
      });
      expect(commit2.kind).toBe('committed');

      // Insert a malformed event row directly into D1 to verify fail-closed handling.
      await db
        .prepare(
          `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
           VALUES ('event', 'evt_malformed', NULL, ?, 1, 0, NULL, ?)`
        )
        .bind(
          JSON.stringify({
            id: '',
            photo_url: '/media/malformed-event-photo.png',
            sources: [{ scan_url: '/sources/malformed-event-scan.png' }],
          }),
          clock.nowIso()
        )
        .run();

      const livingIds = await repo.getLivingPersonIds();
      expect(livingIds.has(pTargetInitial.id)).toBe(true);
      expect(livingIds.has(pDec.id)).toBe(false);

      batchCalls = 0;
      const isLinked = repo.isMediaUrlLinkedToLivingPerson?.bind(repo);
      if (!isLinked) {
        throw new Error('Expected D1EntityReadStore.isMediaUrlLinkedToLivingPerson');
      }

      // First lookup populates cache; subsequent lookups at the same head_revision_id must hit cache.
      expect(await isLinked('/media/living-event-canary.png', livingIds)).toBe(true);
      const batchCallsAfterWarmup = batchCalls;
      expect(batchCallsAfterWarmup).toBeGreaterThan(0);

      expect(await isLinked('/sources/living-scan-canary.png', livingIds)).toBe(true);
      expect(await isLinked('/media/deleted-event-photo.png', livingIds)).toBe(true);
      expect(await isLinked('/sources/deleted-event-scan.png', livingIds)).toBe(true);
      expect(await isLinked('/media/rev-only-event-photo.png', livingIds)).toBe(true);
      expect(await isLinked('/sources/rev-only-event-scan.png', livingIds)).toBe(true);
      expect(await isLinked('/media/malformed-event-photo.png', livingIds)).toBe(true);
      expect(await isLinked('/sources/malformed-event-scan.png', livingIds)).toBe(true);
      expect(await isLinked('/media/deceased-event-photo.png', livingIds)).toBe(false);
      expect(await isLinked('/sources/deceased-event-scan.png', livingIds)).toBe(false);
      expect(batchCalls).toBe(batchCallsAfterWarmup);
    } finally {
      await mf.dispose();
    }
  });
});
