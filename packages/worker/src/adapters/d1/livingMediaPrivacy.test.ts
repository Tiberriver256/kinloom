import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  asRevisionId,
  asSha256Hex,
  type KinloomSiteConfig,
  KinloomSiteConfigSchema,
  toEntityPayload,
} from '@kinloom/core';
import {
  createKinloomServer,
  FakeAuthProvider,
  FixedClock,
  InMemoryDiscussionStore,
  InMemoryEmailSender,
  InMemoryIncrementalBundleCache,
  InMemoryMediaStore,
  InMemoryUserOnboardingStore,
  KinloomHttpError,
  MediaService,
  WikiWriteService,
} from '@kinloom/server';
import { createSyntheticEvent, createSyntheticHistoricalPerson } from '@kinloom/server/testing';
import { describe, expect, it } from 'vitest';
import { createMiniflareWorker } from '../../testing/createMiniflareWorker.js';
import type { D1Database } from '../../types.js';
import { validateAdditiveMigrationSql } from '../cloudflareWorkersSelfUpdate.js';
import { createD1ArchiveRepository } from '../d1Repository.js';
import {
  backfillMediaUrlReferences,
  dedupeMediaUrlReferenceRows,
  evaluateMediaUrlReferenceRows,
  extractMediaUrlReferenceRows,
  extractMediaUrlReferencesFromOperations,
  hasPlacePhotoReferenceRow,
} from './mediaUrlReferences.js';
import { D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS, getD1SchemaCapability } from './schemaCapabilities.js';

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
const MEDIA_URL_REFERENCES_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../../../migrations/0015_media_url_references.sql'),
  'utf8'
);
const PORTRAIT_MEDIA_LINKS_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../../../migrations/0018_portrait_media_links.sql'),
  'utf8'
);
const BACKFILL_ENTITY_CURSORS_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../../../migrations/0019_backfill_entity_cursors.sql'),
  'utf8'
);
const PLACE_MEDIA_URL_REFERENCES_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../../../migrations/0022_place_media_url_references.sql'),
  'utf8'
);

const TEST_SITE_CONFIG: KinloomSiteConfig = KinloomSiteConfigSchema.parse({
  site: {
    title: 'Example Family Archive',
    familyName: 'Jones',
    gedcomSourceName: 'SYNTHETIC_ARCHIVE',
  },
  privacy: {
    stripLivingPortraits: true,
  },
});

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
    const mf = createMiniflareWorker({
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

  it('detects active, soft-deleted, revision-only, and malformed event photo_url, local source_url, and sources[].scan_url while allowing deceased-only events', async () => {
    const mf = createMiniflareWorker({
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
        source_url: '/sources/living-event-direct.pdf',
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

      expect(await isLinked('/sources/living-event-direct.pdf', livingIds)).toBe(true);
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

  it('uses indexed media_url_references without scanning revisions, protects soft-deleted living event media, and runs MediaService.getMedia in 1 D1 round-trip', async () => {
    expect(validateAdditiveMigrationSql(MEDIA_URL_REFERENCES_MIGRATION_SQL).ok).toBe(true);

    const mf = createMiniflareWorker({
      d1Databases: { DB: 'living-media-indexed-db' },
    });

    try {
      const rawDb = (await mf.getD1Database('DB')) as unknown as D1Database;
      const preparedQueries: string[] = [];
      let batchCalls = 0;

      const db: D1Database = {
        prepare: (query) => {
          preparedQueries.push(query);
          return rawDb.prepare(query);
        },
        batch: async (statements) => {
          batchCalls += 1;
          return rawDb.batch(statements);
        },
        exec: (query) => rawDb.exec(query),
      };

      await applySqlScript(db, INITIAL_MIGRATION_SQL);
      await applySqlScript(db, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(db, REVISION_BATCHES_MIGRATION_SQL);
      await applySqlScript(db, MEDIA_URL_REFERENCES_MIGRATION_SQL);
      await applySqlScript(db, PLACE_MEDIA_URL_REFERENCES_MIGRATION_SQL);

      const clock = new FixedClock('2026-06-01T12:00:00.000Z');
      const repo = createD1ArchiveRepository(db, { clock });
      const mediaStore = new InMemoryMediaStore();
      const pngBody = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
      const dummySha = asSha256Hex('a'.repeat(64));
      for (const key of [
        'media/idx-active.png',
        'media/idx-deceased.png',
        'media/idx-event.png',
        'media/idx-soft-deleted-event-media.png',
        'media/idx-soft-deleted-event-photo.png',
        'sources/idx-soft-deleted-event-source.pdf',
        'media/idx-historical-portrait.png',
        'media/idx-historical-thumb.png',
        'sources/idx-living-doc.pdf',
      ]) {
        await mediaStore.put({
          key,
          body: pngBody,
          contentType: key.endsWith('.pdf') ? 'application/pdf' : 'image/png',
          sha256: dummySha,
        });
      }

      const wikiWriteService = new WikiWriteService({
        repository: repo,
        bundleCache: new InMemoryIncrementalBundleCache(TEST_SITE_CONFIG, clock),
        clock,
        siteConfig: TEST_SITE_CONFIG,
      });
      const mediaService = new MediaService({
        repository: repo,
        mediaStore,
        wikiWriteService,
        siteConfig: TEST_SITE_CONFIG,
        mode: 'private',
      });

      const author = {
        author_id: 'alex@example.com',
        author_name: 'Alex Garcia',
        author_type: 'human' as const,
      };

      const pCorr = createSyntheticHistoricalPerson({
        id: 'p_idx_corr',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        birth_edtf: '1990-06-15',
        death_edtf: '2020-01-01',
        is_living: false,
        portrait_url: '/media/idx-historical-portrait.png',
        thumb_url: 'media/idx-historical-thumb.png',
      });
      const pDec = createSyntheticHistoricalPerson({
        id: 'p_idx_dec',
        slug: 'zhang-wei',
        full_name: 'Zhang Wei',
        birth_edtf: '1885-05-05',
        death_edtf: '1960-05-05',
        is_living: false,
      });
      const evt = createSyntheticEvent({
        id: 'evt_idx_reunion',
        title: 'Reunion',
        participants: [{ person_id: pDec.id, role: 'principal' }],
      });
      const evtSoftDeleted = createSyntheticEvent({
        id: 'evt_idx_soft_deleted',
        title: 'Soft Deleted Living Reunion',
        participants: [{ person_id: pCorr.id, role: 'principal' }],
        photo_url: '/media/idx-soft-deleted-event-photo.png',
        source_url: '/sources/idx-soft-deleted-event-source.pdf',
      });

      const c1 = await repo.commitAtomicMutations({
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
            summary: 'Create p_idx_corr',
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
            summary: 'Create p_idx_dec',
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
            summary: 'Create event initially with deceased participant only',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(evt),
          },
          {
            entity_type: 'event',
            entity_id: evtSoftDeleted.id,
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create living event that will be soft-deleted',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(evtSoftDeleted),
          },
          {
            entity_type: 'media',
            entity_id: 'med_idx_active',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create active media for p_idx_corr',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_idx_active',
              kind: 'portrait',
              person_id: pCorr.id,
              file: '/media/idx-active.png',
              thumb_file: 'sources/idx-living-doc.pdf',
              caption: 'Active portrait',
            },
          },
          {
            entity_type: 'media',
            entity_id: 'med_idx_deleted',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create soft-deleted media for p_idx_corr',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_idx_deleted',
              kind: 'portrait',
              person_id: pCorr.id,
              file: '/media/idx-soft-deleted.png',
              caption: 'Soft-deleted',
            },
          },
          {
            entity_type: 'media',
            entity_id: 'med_idx_event',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create event-linked media',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_idx_event',
              kind: 'portrait',
              event_id: evt.id,
              file: '/media/idx-event.png',
              caption: 'Event photo',
            },
          },
          {
            entity_type: 'media',
            entity_id: 'med_idx_soft_deleted_event',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create media linked to event that will be soft-deleted',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_idx_soft_deleted_event',
              kind: 'portrait',
              event_id: evtSoftDeleted.id,
              file: '/media/idx-soft-deleted-event-media.png',
              caption: 'Soft-deleted event media',
            },
          },
          {
            entity_type: 'media',
            entity_id: 'med_idx_dec',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create deceased media',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_idx_dec',
              kind: 'portrait',
              person_id: pDec.id,
              file: '/media/idx-deceased.png',
              caption: 'Deceased portrait',
            },
          },
        ],
      });
      expect(c1.kind).toBe('committed');
      if (c1.kind !== 'committed') {
        throw new Error('Expected committed');
      }

      const pCorrRevId = c1.revisions.find((r) => r.entity_id === pCorr.id)!.revision_id;
      const deletedRevId = c1.revisions.find((r) => r.entity_id === 'med_idx_deleted')!.revision_id;
      const evtRevId = c1.revisions.find((r) => r.entity_id === evt.id)!.revision_id;
      const evtSoftDeletedRevId = c1.revisions.find((r) => r.entity_id === evtSoftDeleted.id)!.revision_id;

      // Soft-delete med_idx_deleted and evtSoftDeleted, mark p_idx_corr living (stripping portraits), and add p_idx_corr to evt
      const c2 = await repo.commitAtomicMutations({
        batch_id: null,
        author,
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'media',
            entity_id: 'med_idx_deleted',
            slug: null,
            action: 'delete',
            expected_parent_revision_id: asRevisionId(deletedRevId),
            summary: 'Soft-delete med_idx_deleted',
            has_primary_source: true,
            before_json: {
              id: 'med_idx_deleted',
              kind: 'portrait',
              person_id: pCorr.id,
              file: '/media/idx-soft-deleted.png',
              caption: 'Soft-deleted',
            },
            after_json: null,
          },
          {
            entity_type: 'event',
            entity_id: evtSoftDeleted.id,
            slug: null,
            action: 'delete',
            expected_parent_revision_id: asRevisionId(evtSoftDeletedRevId),
            summary: 'Soft-delete living event',
            has_primary_source: true,
            before_json: toEntityPayload(evtSoftDeleted),
            after_json: null,
          },
          {
            entity_type: 'person',
            entity_id: pCorr.id,
            slug: pCorr.slug,
            action: 'update',
            expected_parent_revision_id: asRevisionId(pCorrRevId),
            summary: 'Mark p_idx_corr living',
            has_primary_source: true,
            before_json: toEntityPayload(pCorr),
            after_json: toEntityPayload({
              ...pCorr,
              death_edtf: '',
              is_living: true,
              portrait_url: null,
              thumb_url: null,
            }),
          },
          {
            entity_type: 'event',
            entity_id: evt.id,
            slug: null,
            action: 'update',
            expected_parent_revision_id: asRevisionId(evtRevId),
            summary: 'Attach living participant to event',
            has_primary_source: true,
            before_json: toEntityPayload(evt),
            after_json: toEntityPayload({
              ...evt,
              participants: [
                { person_id: pDec.id, role: 'principal' },
                { person_id: pCorr.id, role: 'attendee' },
              ],
            }),
          },
        ],
      });
      expect(c2.kind).toBe('committed');

      // Cold-start MediaService.getMedia: 1 D1 batch checks meta + living people + media_url_references
      batchCalls = 0;
      const deceasedResult = await mediaService.getMedia({ key: 'idx-deceased.png', rangeHeader: null });
      expect(deceasedResult.status).toBe(200);
      expect(batchCalls).toBe(1);
      expect(getD1SchemaCapability(db, 'mediaUrlReferences')).toBe(true);

      // Warm MediaService.getMedia calls execute at most 1 D1 batch round-trip
      batchCalls = 0;
      await expect(mediaService.getMedia({ key: 'idx-active.png', rangeHeader: null })).rejects.toThrow(
        KinloomHttpError
      );
      expect(batchCalls).toBe(1);

      batchCalls = 0;
      await expect(
        mediaService.getMedia({ key: 'idx-living-doc.pdf', rangeHeader: null, prefix: 'sources' })
      ).rejects.toThrow(KinloomHttpError);
      expect(batchCalls).toBe(1);

      batchCalls = 0;
      await expect(mediaService.getMedia({ key: 'idx-event.png', rangeHeader: null })).rejects.toThrow(
        KinloomHttpError
      );
      expect(batchCalls).toBe(1);

      // Soft-deleted living-participant event must still block BOTH media_event AND event_person URLs
      batchCalls = 0;
      await expect(
        mediaService.getMedia({ key: 'idx-soft-deleted-event-media.png', rangeHeader: null })
      ).rejects.toThrow(KinloomHttpError);
      expect(batchCalls).toBe(1);

      batchCalls = 0;
      await expect(
        mediaService.getMedia({ key: 'idx-soft-deleted-event-photo.png', rangeHeader: null })
      ).rejects.toThrow(KinloomHttpError);
      expect(batchCalls).toBe(1);

      batchCalls = 0;
      await expect(
        mediaService.getMedia({
          key: 'idx-soft-deleted-event-source.pdf',
          rangeHeader: null,
          prefix: 'sources',
        })
      ).rejects.toThrow(KinloomHttpError);
      expect(batchCalls).toBe(1);

      // Unrelated edit (place create) must still take 1 D1 round-trip on the next MediaService.getMedia call
      const c3 = await repo.commitAtomicMutations({
        batch_id: null,
        author,
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'place',
            entity_id: 'plc_unrelated',
            slug: 'unrelated-place',
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create unrelated place',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'plc_unrelated',
              slug: 'unrelated-place',
              name: 'Meadow',
              hierarchy: ['Meadow'],
            },
          },
        ],
      });
      expect(c3.kind).toBe('committed');

      batchCalls = 0;
      const postEditRes = await mediaService.getMedia({ key: 'idx-deceased.png', rangeHeader: null });
      expect(postEditRes.status).toBe(200);
      expect(batchCalls).toBe(1);

      // Direct isMediaUrlLinkedToLivingPerson regression check: never scans `revisions`
      const livingIds = await repo.getLivingPersonIds();
      preparedQueries.length = 0;
      expect(await repo.isMediaUrlLinkedToLivingPerson!('media/idx-active.png', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('idx-active.png', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/idx-soft-deleted.png', livingIds)).toBe(true);
      expect(
        await repo.isMediaUrlLinkedToLivingPerson!('/media/idx-historical-portrait.png', livingIds)
      ).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/idx-historical-thumb.png', livingIds)).toBe(
        true
      );
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/idx-event.png', livingIds)).toBe(true);
      expect(
        await repo.isMediaUrlLinkedToLivingPerson!('/media/idx-soft-deleted-event-media.png', livingIds)
      ).toBe(true);
      expect(
        await repo.isMediaUrlLinkedToLivingPerson!('/media/idx-soft-deleted-event-photo.png', livingIds)
      ).toBe(true);
      expect(
        await repo.isMediaUrlLinkedToLivingPerson!('/sources/idx-soft-deleted-event-source.pdf', livingIds)
      ).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/sources/idx-living-doc.pdf', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/idx-deceased.png', livingIds)).toBe(false);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/idx-active.png', new Set())).toBe(false);

      // Assert zero queries prepared by isMediaUrlLinkedToLivingPerson scan `revisions`
      const revisionScanQueries = preparedQueries.filter((sql) => /\bFROM\s+revisions\b/i.test(sql));
      expect(revisionScanQueries).toEqual([]);
    } finally {
      await mf.dispose();
    }
  });

  it('fails closed on malformed media payloads in live mutations and during watermark backfill', async () => {
    const mf = createMiniflareWorker({
      d1Databases: { DB: 'living-media-malformed-db' },
    });

    try {
      const db = (await mf.getD1Database('DB')) as unknown as D1Database;
      await applySqlScript(db, INITIAL_MIGRATION_SQL);
      await applySqlScript(db, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(db, REVISION_BATCHES_MIGRATION_SQL);
      await applySqlScript(db, MEDIA_URL_REFERENCES_MIGRATION_SQL);
      await applySqlScript(db, PLACE_MEDIA_URL_REFERENCES_MIGRATION_SQL);

      const clock = new FixedClock('2026-06-01T12:00:00.000Z');
      const repo = createD1ArchiveRepository(db, { clock });
      const mediaStore = new InMemoryMediaStore();
      const malBody = new Uint8Array([1, 2, 3]).buffer;
      const malSha = asSha256Hex('b'.repeat(64));
      await mediaStore.put({
        key: 'media/malformed-live.png',
        body: malBody,
        contentType: 'image/png',
        sha256: malSha,
      });
      await mediaStore.put({
        key: 'media/malformed-thumb.png',
        body: malBody,
        contentType: 'image/png',
        sha256: malSha,
      });
      const wikiWriteService = new WikiWriteService({
        repository: repo,
        bundleCache: new InMemoryIncrementalBundleCache(TEST_SITE_CONFIG, clock),
        clock,
        siteConfig: TEST_SITE_CONFIG,
      });
      const mediaService = new MediaService({
        repository: repo,
        mediaStore,
        wikiWriteService,
        siteConfig: TEST_SITE_CONFIG,
        mode: 'private',
      });

      const pLiving = createSyntheticHistoricalPerson({
        id: 'p_mal_liv',
        slug: 'alex-garcia',
        full_name: 'Alex Garcia',
        birth_edtf: '1995-03-10',
        death_edtf: '',
        is_living: true,
      });

      const commit = await repo.commitAtomicMutations({
        batch_id: null,
        author: {
          author_id: 'alex@example.com',
          author_name: 'Alex Garcia',
          author_type: 'human',
        },
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: pLiving.id,
            slug: pLiving.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create living person',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(pLiving),
          },
          {
            entity_type: 'media',
            entity_id: 'med_malformed_live',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Malformed media payload missing required kind',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_malformed_live',
              file: '/media/malformed-live.png',
              thumb_file: 'media/malformed-thumb.png',
              // Deliberately missing `kind` to fail safeParseEntityPayload('media', ...)
            },
          },
        ],
      });
      expect(commit.kind).toBe('committed');

      await expect(mediaService.getMedia({ key: 'malformed-live.png', rangeHeader: null })).rejects.toThrow(
        KinloomHttpError
      );
      await expect(mediaService.getMedia({ key: 'malformed-thumb.png', rangeHeader: null })).rejects.toThrow(
        KinloomHttpError
      );

      const livingIds = await repo.getLivingPersonIds();
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/malformed-live.png', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/malformed-thumb.png', livingIds)).toBe(true);
    } finally {
      await mf.dispose();
    }
  });

  it('recovers without permanent false caching on the same isolate, bounds backfill across revisions and entities, and is idempotent', async () => {
    const mf = createMiniflareWorker({
      d1Databases: { DB: 'living-media-backfill-db' },
    });

    try {
      const rawDb = (await mf.getD1Database('DB')) as unknown as D1Database;
      const preparedQueries: string[] = [];
      const db: D1Database = {
        prepare: (query) => {
          preparedQueries.push(query);
          return rawDb.prepare(query);
        },
        batch: (statements) => rawDb.batch(statements),
        exec: (query) => rawDb.exec(query),
      };

      // Step 1: Provision pre-0015 archive and populate historical entities + revisions
      await applySqlScript(db, INITIAL_MIGRATION_SQL);
      await applySqlScript(db, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(db, REVISION_BATCHES_MIGRATION_SQL);

      const clock = new FixedClock('2026-06-01T12:00:00.000Z');
      const repo = createD1ArchiveRepository(db, { clock });
      const author = {
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human' as const,
      };

      const pLiv = createSyntheticHistoricalPerson({
        id: 'p_bf_liv',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        birth_edtf: '1992-04-01',
        death_edtf: '',
        is_living: true,
        portrait_url: '/media/bf-portrait.png',
      });
      const pDec = createSyntheticHistoricalPerson({
        id: 'p_bf_dec',
        slug: 'zhang-wei',
        full_name: 'Zhang Wei',
        birth_edtf: '1880-01-01',
        death_edtf: '1955-01-01',
        is_living: false,
      });
      const evtLiv = createSyntheticEvent({
        id: 'evt_bf_liv',
        title: 'Pre-0015 Living Event',
        participants: [{ person_id: pLiv.id, role: 'principal' }],
        photo_url: '/media/bf-event-photo.png',
        source_url: '/sources/bf-event-source.pdf',
      });

      const seedCommit = await repo.commitAtomicMutations({
        batch_id: null,
        author,
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: pLiv.id,
            slug: pLiv.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create living person before 0015',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(pLiv),
          },
          {
            entity_type: 'person',
            entity_id: pDec.id,
            slug: pDec.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create deceased person before 0015',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(pDec),
          },
          {
            entity_type: 'event',
            entity_id: evtLiv.id,
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create living event before 0015',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(evtLiv),
          },
          {
            entity_type: 'media',
            entity_id: 'med_bf_liv',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create living media before 0015',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_bf_liv',
              kind: 'portrait',
              person_id: pLiv.id,
              file: '/media/bf-living.png',
              caption: 'Pre-migration living media',
            },
          },
          {
            entity_type: 'media',
            entity_id: 'med_bf_malformed',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create malformed media before 0015',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_bf_malformed',
              file: '/media/bf-malformed.png',
            },
          },
          {
            entity_type: 'media',
            entity_id: 'med_bf_dec',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create deceased media before 0015',
            has_primary_source: true,
            before_json: null,
            after_json: {
              id: 'med_bf_dec',
              kind: 'portrait',
              person_id: pDec.id,
              file: '/media/bf-deceased.png',
              caption: 'Pre-migration deceased media',
            },
          },
        ],
      });
      expect(seedCommit.kind).toBe('committed');

      // Pre-0015 commit caches `mediaUrlReferencesTable` as `false` for the 30s TTL while
      // leaving `mediaUrlReferences` unset so in-place migration 0015 + backfill recover cleanly.
      const preMigrationCheckMs = Date.now();
      expect(await repo.isMediaUrlLinkedToLiving!('/media/bf-living.png')).toBe(true);
      expect(getD1SchemaCapability(db, 'mediaUrlReferences', preMigrationCheckMs)).toBeUndefined();
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesTable', preMigrationCheckMs)).toBe(false);
      expect(
        getD1SchemaCapability(
          db,
          'mediaUrlReferencesTable',
          preMigrationCheckMs + D1_SCHEMA_CAPABILITY_NEGATIVE_TTL_MS
        )
      ).toBeUndefined();

      // Step 2: Apply 0015 + 0022 migrations on the SAME db handle (backfill not yet run)
      await applySqlScript(db, MEDIA_URL_REFERENCES_MIGRATION_SQL);
      await applySqlScript(db, PLACE_MEDIA_URL_REFERENCES_MIGRATION_SQL);

      // Before backfill completes, reads fall back safely and still do NOT cache `false`
      expect(await repo.isMediaUrlLinkedToLiving!('/media/bf-portrait.png')).toBe(true);
      expect(await repo.isMediaUrlLinkedToLiving!('/media/bf-living.png')).toBe(true);
      expect(await repo.isMediaUrlLinkedToLiving!('/media/bf-event-photo.png')).toBe(true);
      expect(await repo.isMediaUrlLinkedToLiving!('/sources/bf-event-source.pdf')).toBe(true);
      expect(await repo.isMediaUrlLinkedToLiving!('/media/bf-malformed.png')).toBe(true);
      expect(await repo.isMediaUrlLinkedToLiving!('/media/bf-deceased.png')).toBe(false);
      expect(getD1SchemaCapability(db, 'mediaUrlReferences')).toBeUndefined();

      // Step 3: Run partial watermark backfill bounded by maxBatches across revisions AND entities
      let entityCursor: { entityType: string; entityId: string } | undefined;
      const step1 = await backfillMediaUrlReferences(db, {
        batchSize: 2,
        maxBatches: 1,
        nowIso: clock.nowIso(),
      });
      expect(step1.complete).toBe(false);
      expect(step1.revisionsScanned).toBe(2);
      expect(step1.entitiesScanned).toBe(0);

      // Drain remaining revision + entity batches with bounded maxBatches = 1 per call
      let iterations = 0;
      let latest = step1;
      while (!latest.complete && iterations < 20) {
        latest = await backfillMediaUrlReferences(db, {
          batchSize: 2,
          maxBatches: 1,
          ...(entityCursor ? { entityCursor } : {}),
          nowIso: clock.nowIso(),
        });
        entityCursor = latest.nextEntityCursor;
        iterations += 1;
      }
      expect(latest.complete).toBe(true);
      expect(iterations).toBeGreaterThan(2);
      expect(getD1SchemaCapability(db, 'mediaUrlReferences')).toBe(true);
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesTable')).toBe(true);
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesMetaSeeded')).toBe(true);

      // Step 4: Re-running backfill is strictly idempotent
      const rerun = await backfillMediaUrlReferences(db, { nowIso: clock.nowIso() });
      expect(rerun.complete).toBe(true);
      expect(rerun.revisionsScanned).toBe(0);
      expect(rerun.entitiesScanned).toBe(0);
      expect(rerun.referencesInserted).toBe(0);

      // Step 5: On the SAME repo & db handle (no isolate restart!), indexed lookups skip `revisions`
      const livingIds = await repo.getLivingPersonIds();
      preparedQueries.length = 0;
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/bf-portrait.png', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/bf-living.png', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/bf-event-photo.png', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/sources/bf-event-source.pdf', livingIds)).toBe(
        true
      );
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/bf-malformed.png', livingIds)).toBe(true);
      expect(await repo.isMediaUrlLinkedToLivingPerson!('/media/bf-deceased.png', livingIds)).toBe(false);
      expect(preparedQueries.filter((sql) => /\bFROM\s+revisions\b/i.test(sql))).toEqual([]);
    } finally {
      await mf.dispose();
    }
  });

  it('sets mediaUrlReferencesMetaSeeded after the first tracked commit to stop repeated init-meta statements while keeping mediaUrlReferences unset until backfill completes', async () => {
    const mf = createMiniflareWorker({
      d1Databases: { DB: 'kinloom-meta-seeded-gate' },
    });
    try {
      const rawDb = (await mf.getD1Database('DB')) as unknown as D1Database;
      await applySqlScript(rawDb, INITIAL_MIGRATION_SQL);
      await applySqlScript(rawDb, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(rawDb, REVISION_BATCHES_MIGRATION_SQL);

      // Pre-populate an existing person BEFORE applying migration 0015 so backfill_complete = 0.
      const preExisting = createSyntheticHistoricalPerson({
        id: 'per_meta_pre',
        slug: 'pre-existing',
        full_name: 'Pre Existing',
      });
      await rawDb
        .prepare(
          `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, updated_at)
           VALUES ('person', ?, ?, ?, 1, 1, '2026-11-27T11:00:00.000Z')`
        )
        .bind(preExisting.id, preExisting.slug, JSON.stringify(preExisting))
        .run();

      await applySqlScript(rawDb, MEDIA_URL_REFERENCES_MIGRATION_SQL);
      await applySqlScript(rawDb, PLACE_MEDIA_URL_REFERENCES_MIGRATION_SQL);

      const batchSqls: string[] = [];
      const stmtSqlMap = new WeakMap<object, string>();
      const rawStmtMap = new WeakMap<object, ReturnType<D1Database['prepare']>>();
      const trackedWrapStmt = (
        stmt: ReturnType<D1Database['prepare']>,
        sql: string
      ): ReturnType<D1Database['prepare']> => {
        const wrapped: ReturnType<D1Database['prepare']> = {
          bind(...values: unknown[]) {
            return trackedWrapStmt(stmt.bind(...values), sql);
          },
          first: (col?: string) => (col !== undefined ? stmt.first(col) : stmt.first()),
          all: () => stmt.all(),
          run: () => stmt.run(),
        };
        stmtSqlMap.set(wrapped, sql);
        rawStmtMap.set(wrapped, stmt);
        return wrapped;
      };
      const db: D1Database = {
        prepare(sql: string) {
          return trackedWrapStmt(rawDb.prepare(sql), sql);
        },
        batch<T = unknown>(stmts: Parameters<D1Database['batch']>[0]) {
          for (const stmt of stmts) {
            const sql = stmtSqlMap.get(stmt as object);
            if (sql) {
              batchSqls.push(sql);
            }
          }
          return rawDb.batch<T>(stmts.map((s) => rawStmtMap.get(s as object) ?? s));
        },
        exec: (sql: string) => rawDb.exec(sql),
      };

      const clock = new FixedClock(new Date('2026-11-27T12:00:00.000Z'));
      const repo = createD1ArchiveRepository(db, {
        privacyConfig: TEST_SITE_CONFIG.privacy,
        clock,
      });

      const p1 = createSyntheticHistoricalPerson({
        id: 'per_meta_1',
        slug: 'meta-one',
        full_name: 'Meta One',
      });
      const p2 = createSyntheticHistoricalPerson({
        id: 'per_meta_2',
        slug: 'meta-two',
        full_name: 'Meta Two',
      });

      // First tracked commit emits MEDIA_URL_REFERENCES_INIT_META_SQL once
      const commit1 = await repo.commitAtomicMutations({
        batch_id: null,
        author: { author_id: 'steward@example.org', author_name: 'Sidney Jones', author_type: 'human' },
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: p1.id,
            slug: p1.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create first tracked person',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(p1),
          },
        ],
      });
      expect(commit1.kind).toBe('committed');
      expect(
        batchSqls.filter((sql) => sql.includes('INSERT OR IGNORE INTO media_url_references_meta'))
      ).toHaveLength(1);
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesMetaSeeded')).toBe(true);
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesTable')).toBe(true);
      // Fail-closed invariant: mediaUrlReferences must remain unset until backfill completes
      expect(getD1SchemaCapability(db, 'mediaUrlReferences')).toBeUndefined();

      // Second tracked commit skips MEDIA_URL_REFERENCES_INIT_META_SQL
      batchSqls.length = 0;
      const commit2 = await repo.commitAtomicMutations({
        batch_id: null,
        author: { author_id: 'steward@example.org', author_name: 'Sidney Jones', author_type: 'human' },
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: p2.id,
            slug: p2.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create second tracked person',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(p2),
          },
        ],
      });
      expect(commit2.kind).toBe('committed');
      expect(
        batchSqls.filter((sql) => sql.includes('INSERT OR IGNORE INTO media_url_references_meta'))
      ).toHaveLength(0);
      expect(getD1SchemaCapability(db, 'mediaUrlReferences')).toBeUndefined();

      // Completing backfill promotes mediaUrlReferences to true
      const bf = await backfillMediaUrlReferences(db, { nowIso: clock.nowIso() });
      expect(bf.complete).toBe(true);
      expect(getD1SchemaCapability(db, 'mediaUrlReferences')).toBe(true);
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesMetaSeeded')).toBe(true);
    } finally {
      await mf.dispose();
    }
  });

  it('persists Phase-2 entity cursors across bounded backfillMediaUrlReferences calls without passing entityCursor and converges to backfill_complete = 1', async () => {
    expect(validateAdditiveMigrationSql(BACKFILL_ENTITY_CURSORS_MIGRATION_SQL).ok).toBe(true);

    const mf = createMiniflareWorker({
      d1Databases: { DB: 'kinloom-persisted-entity-cursor-db' },
    });
    try {
      const db = (await mf.getD1Database('DB')) as unknown as D1Database;
      await applySqlScript(db, INITIAL_MIGRATION_SQL);
      await applySqlScript(db, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(db, REVISION_BATCHES_MIGRATION_SQL);
      await applySqlScript(db, MEDIA_URL_REFERENCES_MIGRATION_SQL);
      await applySqlScript(db, PORTRAIT_MEDIA_LINKS_MIGRATION_SQL);
      await applySqlScript(db, BACKFILL_ENTITY_CURSORS_MIGRATION_SQL);
      await applySqlScript(db, PLACE_MEDIA_URL_REFERENCES_MIGRATION_SQL);

      const clock = new FixedClock(new Date('2026-12-10T14:00:00.000Z'));
      const repo = createD1ArchiveRepository(db, {
        privacyConfig: TEST_SITE_CONFIG.privacy,
        clock,
      });

      const pLiving = createSyntheticHistoricalPerson({
        id: 'per_c_liv',
        slug: 'sidney-cursor',
        full_name: 'Sidney Jones',
        birth_edtf: '1995-05-05',
        is_living: true,
        portrait_url: '/media/cursor-liv-portrait.jpg',
      });
      const pDec1 = createSyntheticHistoricalPerson({
        id: 'per_c_dec1',
        slug: 'zhang-cursor-1',
        full_name: 'Zhang Wei',
        birth_edtf: '1880-01-01',
        death_edtf: '1950-01-01',
        is_living: false,
      });
      const pDec2 = createSyntheticHistoricalPerson({
        id: 'per_c_dec2',
        slug: 'alex-cursor-2',
        full_name: 'Alex Garcia',
        birth_edtf: '1890-01-01',
        death_edtf: '1960-01-01',
        is_living: false,
      });
      const evt1 = createSyntheticEvent({
        id: 'evt_c_01',
        title: 'Family Gathering',
        participants: [{ person_id: pLiving.id, role: 'principal' }],
        photo_url: '/media/cursor-evt1.jpg',
      });
      const evt2 = createSyntheticEvent({
        id: 'evt_c_02',
        title: 'Census Record',
        participants: [{ person_id: pDec1.id, role: 'principal' }],
      });
      const med1 = {
        id: 'med_c_01',
        kind: 'portrait',
        person_id: pLiving.id,
        file: '/media/cursor-med1.jpg',
        caption: 'Living photo',
      };
      const med2 = {
        id: 'med_c_02',
        kind: 'portrait',
        person_id: pDec1.id,
        file: '/media/cursor-med2.jpg',
        caption: 'Deceased photo',
      };

      // Seed 7 entities directly across event, media, and person plus a revision watermark at head_rev = 50
      // with backfill_complete = 0 to reproduce the exact stuck Phase-2 production state.
      const entitySeeds: Array<['event' | 'media' | 'person', string, string | null, unknown]> = [
        ['event', evt1.id, null, evt1],
        ['event', evt2.id, null, evt2],
        ['media', med1.id, null, med1],
        ['media', med2.id, null, med2],
        ['person', pDec1.id, pDec1.slug, pDec1],
        ['person', pDec2.id, pDec2.slug, pDec2],
        ['person', pLiving.id, pLiving.slug, pLiving],
      ];
      for (const [entityType, entityId, slug, payload] of entitySeeds) {
        await db
          .prepare(
            `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, updated_at)
             VALUES (?, ?, ?, ?, 50, 1, '2026-12-10T12:00:00.000Z')`
          )
          .bind(entityType, entityId, slug, JSON.stringify(payload))
          .run();
      }
      await db
        .prepare(
          `INSERT INTO media_url_references_meta (id, backfilled_revision_id, backfill_complete, updated_at)
           VALUES (1, 50, 0, '2026-12-10T12:00:00.000Z')`
        )
        .run();

      const observedCursors: Array<{ type: string | null; id: string | null }> = [];
      let latest = { complete: false };
      let ticks = 0;
      while (!latest.complete && ticks < 10) {
        latest = await backfillMediaUrlReferences(db, {
          batchSize: 2,
          maxBatches: 1,
          nowIso: clock.nowIso(),
        });
        const metaRow = await db
          .prepare(
            'SELECT backfill_complete, entity_cursor_type, entity_cursor_id FROM media_url_references_meta WHERE id = 1'
          )
          .first<{
            backfill_complete: number;
            entity_cursor_type: string | null;
            entity_cursor_id: string | null;
          }>();
        observedCursors.push({
          type: metaRow?.entity_cursor_type ?? null,
          id: metaRow?.entity_cursor_id ?? null,
        });
        ticks += 1;
      }

      expect(latest.complete).toBe(true);
      expect(ticks).toBe(4);
      expect(observedCursors).toEqual([
        { type: 'event', id: 'evt_c_02' },
        { type: 'media', id: 'med_c_02' },
        { type: 'person', id: 'per_c_dec2' },
        { type: null, id: null },
      ]);

      const finalMeta = await db
        .prepare(
          'SELECT backfilled_revision_id, backfill_complete, entity_cursor_type, entity_cursor_id FROM media_url_references_meta WHERE id = 1'
        )
        .first<{
          backfilled_revision_id: number;
          backfill_complete: number;
          entity_cursor_type: string | null;
          entity_cursor_id: string | null;
        }>();
      expect(finalMeta).toEqual({
        backfilled_revision_id: 50,
        backfill_complete: 1,
        entity_cursor_type: null,
        entity_cursor_id: null,
      });
      expect(getD1SchemaCapability(db, 'mediaUrlReferences')).toBe(true);

      // Indexed lookups now cover all 3 entity types including the last entity scanned on tick 4
      expect(await repo.isMediaUrlLinkedToLiving!('/media/cursor-evt1.jpg')).toBe(true);
      expect(await repo.isMediaUrlLinkedToLiving!('/media/cursor-med1.jpg')).toBe(true);
      expect(await repo.isMediaUrlLinkedToLiving!('/media/cursor-liv-portrait.jpg')).toBe(true);
      expect(await repo.isMediaUrlLinkedToLiving!('/media/cursor-med2.jpg')).toBe(false);
    } finally {
      await mf.dispose();
    }
  });
});

describe('mediaUrlReferences pure helpers', () => {
  it('extracts, deduplicates, and evaluates person portraits, media people, events, and malformed payloads', () => {
    const personRows = extractMediaUrlReferenceRows('person', 'p_1', {
      portrait_url: 'media/a.png?v=1',
      thumb_url: '/media/a.png',
    });
    expect(personRows).toEqual([
      {
        media_url: '/media/a.png',
        source_kind: 'person_portrait',
        entity_id: 'p_1',
        linked_person_id: 'p_1',
        linked_event_id: null,
        is_malformed: 0,
      },
    ]);

    const mediaRows = extractMediaUrlReferenceRows('media', 'm_1', {
      id: 'm_1',
      kind: 'portrait',
      person_id: 'p_1',
      person_ids: ['p_1', 'p_2'],
      event_id: 'evt_1',
      file: '/media/m1.png',
      poster_url: 'sources/m1.pdf',
      caption: 'Group',
    });
    expect(dedupeMediaUrlReferenceRows([...mediaRows, ...mediaRows])).toHaveLength(6);

    const syntheticEvt = createSyntheticEvent({
      id: 'evt_1',
      title: 'Reunion',
      participants: [{ person_id: 'p_1', role: 'principal' }],
      photo_url: '/media/evt1.png',
      source_url: '/sources/evt1-doc.pdf',
      sources: [{ source_id: 'src_1', confidence: 'high', scan_url: 'sources/evt1-scan.png' }],
    });
    const eventRows = extractMediaUrlReferenceRows('event', 'evt_1', toEntityPayload(syntheticEvt));
    expect(eventRows).toHaveLength(3);
    expect(eventRows.every((r) => r.source_kind === 'event_person' && r.is_malformed === 0)).toBe(true);
    expect(evaluateMediaUrlReferenceRows(eventRows, new Set(['p_1']))).toBe(true);
    expect(evaluateMediaUrlReferenceRows(eventRows, new Set(['p_other']))).toBe(false);

    const malformedRows = extractMediaUrlReferenceRows('media', 'm_bad', {
      id: 'm_bad',
      file: 'bad.png',
      transcript_url: '/sources/bad.txt',
    });
    expect(malformedRows).toEqual([
      {
        media_url: '/media/bad.png',
        source_kind: 'media_malformed',
        entity_id: 'm_bad',
        linked_person_id: null,
        linked_event_id: null,
        is_malformed: 1,
      },
      {
        media_url: '/sources/bad.txt',
        source_kind: 'media_malformed',
        entity_id: 'm_bad',
        linked_person_id: null,
        linked_event_id: null,
        is_malformed: 1,
      },
    ]);

    const placeRows = extractMediaUrlReferenceRows('place', 'pl_living_home', {
      id: 'pl_living_home',
      slug: 'living-home',
      name: 'Living Home',
      full_name: 'Living Home, Oregon',
      place_type: 'homestead',
      parent_id: null,
      lat: 45.5,
      lng: -122.6,
      photo_url: '/media/living-home-photo.png',
      sources: [{ source_id: 'src_deed', confidence: 'high', scan_url: 'sources/living-home-deed.pdf' }],
    });
    expect(placeRows).toEqual([
      {
        media_url: '/media/living-home-photo.png',
        source_kind: 'place_photo',
        entity_id: 'pl_living_home',
        linked_person_id: null,
        linked_event_id: null,
        is_malformed: 0,
      },
      {
        media_url: '/sources/living-home-deed.pdf',
        source_kind: 'place_photo',
        entity_id: 'pl_living_home',
        linked_person_id: null,
        linked_event_id: null,
        is_malformed: 0,
      },
    ]);
    expect(hasPlacePhotoReferenceRow(placeRows)).toBe(true);
    expect(evaluateMediaUrlReferenceRows(placeRows, new Set(['p_liv']), new Set(['pl_living_home']))).toBe(
      true
    );
    expect(evaluateMediaUrlReferenceRows(placeRows, new Set(['p_liv']), new Set())).toBe(false);
    // Fails closed if livingOnlyPlaceIds is omitted
    expect(evaluateMediaUrlReferenceRows(placeRows, new Set(['p_liv']))).toBe(true);

    const malformedPlaceRows = extractMediaUrlReferenceRows('place', 'pl_bad', {
      id: '',
      photo_url: '/media/malformed-place.png',
      sources: [{ scan_url: '/sources/malformed-place-deed.pdf' }],
    });
    expect(malformedPlaceRows.every((r) => r.source_kind === 'place_malformed' && r.is_malformed === 1)).toBe(
      true
    );
    expect(evaluateMediaUrlReferenceRows(malformedPlaceRows, new Set(['p_liv']), new Set())).toBe(true);

    const opPlaceRows = extractMediaUrlReferencesFromOperations([
      {
        entity_type: 'place',
        entity_id: 'pl_living_home',
        slug: 'living-home',
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Create living place',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'pl_living_home',
          slug: 'living-home',
          name: 'Living Home',
          full_name: 'Living Home, Oregon',
          place_type: 'homestead',
          parent_id: null,
          lat: 45.5,
          lng: -122.6,
          photo_url: '/media/living-home-photo.png',
        },
      },
    ]);
    expect(opPlaceRows).toHaveLength(1);
    expect(opPlaceRows[0]?.source_kind).toBe('place_photo');

    expect(evaluateMediaUrlReferenceRows(malformedRows, new Set(['p_any']))).toBe(true);
    expect(evaluateMediaUrlReferenceRows(malformedRows, new Set())).toBe(false);
    expect(evaluateMediaUrlReferenceRows(personRows, new Set(['p_1']))).toBe(true);
    expect(evaluateMediaUrlReferenceRows(personRows, new Set(['p_other']))).toBe(false);
  });
});

describe('D1EntityReadStore batched living-media checks and independent cold loads', () => {
  const isLivingFullSql = (sql: string): boolean =>
    sql.includes('FROM entities') &&
    sql.includes("entity_type = 'person'") &&
    sql.includes('deleted_at IS NULL') &&
    sql.includes('$.is_living');

  it('executes concurrent cold getLivingPersonIds and isMediaUrlLinkedToLiving loads independently without sharing a D1 Promise across requests', async () => {
    const mf = createMiniflareWorker({
      d1Databases: { DB: 'living-media-coalesce-db' },
    });

    try {
      const rawDb = (await mf.getD1Database('DB')) as unknown as D1Database;
      await applySqlScript(rawDb, INITIAL_MIGRATION_SQL);
      await applySqlScript(rawDb, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(rawDb, REVISION_BATCHES_MIGRATION_SQL);
      await applySqlScript(rawDb, MEDIA_URL_REFERENCES_MIGRATION_SQL);
      await applySqlScript(rawDb, PLACE_MEDIA_URL_REFERENCES_MIGRATION_SQL);

      const clock = new FixedClock('2026-06-01T12:00:00.000Z');
      const seedRepo = createD1ArchiveRepository(rawDb, { clock });
      const author = {
        author_id: 'alex@example.com',
        author_name: 'Alex Garcia',
        author_type: 'human' as const,
      };
      const pLiving = createSyntheticHistoricalPerson({
        id: 'p_coal_liv',
        slug: 'alex-garcia-coal',
        full_name: 'Alex Garcia',
        birth_edtf: '1994-03-10',
        death_edtf: '',
        is_living: true,
        portrait_url: '/media/coal-living.jpg',
      });
      const pDeceased = createSyntheticHistoricalPerson({
        id: 'p_coal_dec',
        slug: 'sidney-jones-coal',
        full_name: 'Sidney Jones',
        birth_edtf: '1885-05-05',
        death_edtf: '1960-05-05',
        is_living: false,
      });
      await seedRepo.commitAtomicMutations({
        batch_id: null,
        author,
        nowIso: clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: pLiving.id,
            slug: pLiving.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed living person',
            has_primary_source: false,
            before_json: null,
            after_json: toEntityPayload(pLiving),
          },
          {
            entity_type: 'person',
            entity_id: pDeceased.id,
            slug: pDeceased.slug,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Seed deceased person',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(pDeceased),
          },
        ],
      });

      const makeColdTrackedDb = () => {
        const stmtSql = new WeakMap<object, string>();
        let livingFullExecutions = 0;
        let batchCalls = 0;
        const wrapStmt = (stmt: ReturnType<D1Database['prepare']>, sql: string) => {
          stmtSql.set(stmt as unknown as object, sql);
          const wrapped = {
            bind: (...values: unknown[]) => wrapStmt(stmt.bind(...values), sql),
            first: <T = unknown>() => stmt.first<T>(),
            all: <T = unknown>() => stmt.all<T>(),
            run: () => stmt.run(),
            __raw: stmt,
          };
          stmtSql.set(wrapped, sql);
          return wrapped as unknown as ReturnType<D1Database['prepare']>;
        };
        const db: D1Database = {
          prepare: (sql) => wrapStmt(rawDb.prepare(sql), sql),
          batch: async (statements) => {
            batchCalls += 1;
            const rawStmts = statements.map((s) => {
              const sql = stmtSql.get(s as unknown as object) ?? '';
              if (isLivingFullSql(sql)) {
                livingFullExecutions += 1;
              }
              return ((s as unknown as { __raw?: unknown }).__raw ?? s) as ReturnType<D1Database['prepare']>;
            });
            return rawDb.batch(rawStmts);
          },
          exec: (query) => rawDb.exec(query),
        };
        return {
          db,
          getLivingFullExecutions: () => livingFullExecutions,
          getBatchCalls: () => batchCalls,
        };
      };

      // 8 concurrent cold getLivingPersonIds calls must NOT share an in-flight D1 Promise (Cloudflare Error 1101 prevention).
      const tracker1 = makeColdTrackedDb();
      const coldRepo1 = createD1ArchiveRepository(tracker1.db, { clock });
      const livingSets = await Promise.all(Array.from({ length: 8 }, () => coldRepo1.getLivingPersonIds()));
      expect(tracker1.getLivingFullExecutions()).toBe(8);
      for (const s of livingSets) {
        expect([...s]).toEqual(['p_coal_liv']);
      }

      // 8 concurrent cold isMediaUrlLinkedToLiving calls execute independently without cross-request Promise sharing.
      const tracker2 = makeColdTrackedDb();
      const coldRepo2 = createD1ArchiveRepository(tracker2.db, { clock });
      const urls = [
        '/media/coal-living.jpg',
        '/media/coal-safe-1.jpg',
        '/media/coal-safe-2.jpg',
        '/media/coal-safe-3.jpg',
        '/media/coal-safe-4.jpg',
        '/media/coal-safe-5.jpg',
        '/media/coal-safe-6.jpg',
        '/media/coal-living.jpg',
      ];
      const checks = await Promise.all(urls.map((u) => coldRepo2.isMediaUrlLinkedToLiving!(u)));
      expect(tracker2.getLivingFullExecutions()).toBe(8);
      expect(checks).toEqual([true, false, false, false, false, false, false, true]);
    } finally {
      await mf.dispose();
    }
  });

  it('hydrates cold podcast episodeCache for 30 un-sized episodes and 120 chapter artworks in <= 2 D1 batches and <= 1 LIVING_FULL_SQL scan while enforcing full living privacy in indexed and legacy modes', async () => {
    const runScenario = async (mode: 'indexed' | 'legacy') => {
      const mf = createMiniflareWorker({
        d1Databases: { DB: `podcast-hydration-${mode}-db` },
      });

      try {
        const rawDb = (await mf.getD1Database('DB')) as unknown as D1Database;
        await applySqlScript(rawDb, INITIAL_MIGRATION_SQL);
        await applySqlScript(rawDb, STEWARD_REVIEWS_MIGRATION_SQL);
        await applySqlScript(rawDb, REVISION_BATCHES_MIGRATION_SQL);
        if (mode === 'indexed') {
          await applySqlScript(rawDb, MEDIA_URL_REFERENCES_MIGRATION_SQL);
          await applySqlScript(rawDb, PLACE_MEDIA_URL_REFERENCES_MIGRATION_SQL);
        }

        const clock = new FixedClock('2026-06-01T12:00:00.000Z');
        const seedRepo = createD1ArchiveRepository(rawDb, { clock });
        const author = {
          author_id: 'steward@example.org',
          author_name: 'Steward Admin',
          author_type: 'human' as const,
        };

        const pDeceased = createSyntheticHistoricalPerson({
          id: 'p_pod_dec',
          slug: 'sidney-jones-pod',
          full_name: 'Sidney Jones',
          birth_edtf: '1884-02-12',
          death_edtf: '1958-10-03',
          is_living: false,
        });
        const pLiving = createSyntheticHistoricalPerson({
          id: 'p_pod_liv',
          slug: 'alex-garcia-pod',
          full_name: 'Alex Garcia',
          birth_edtf: '1992-06-18',
          death_edtf: '',
          is_living: true,
          portrait_url: '/media/pod-art-historical-portrait.jpg',
        });
        const evtLiving = createSyntheticEvent({
          id: 'evt_pod_liv',
          title: 'Living Reunion',
          participants: [{ person_id: pLiving.id, role: 'principal' }],
          photo_url: '/media/pod-art-event.jpg',
        });

        await seedRepo.commitAtomicMutations({
          batch_id: null,
          author,
          nowIso: clock.nowIso(),
          operations: [
            {
              entity_type: 'person',
              entity_id: pDeceased.id,
              slug: pDeceased.slug,
              action: 'create',
              expected_parent_revision_id: null,
              summary: 'Seed deceased person',
              has_primary_source: true,
              before_json: null,
              after_json: toEntityPayload(pDeceased),
            },
            {
              entity_type: 'person',
              entity_id: pLiving.id,
              slug: pLiving.slug,
              action: 'create',
              expected_parent_revision_id: null,
              summary: 'Seed living person with historical portrait',
              has_primary_source: false,
              before_json: null,
              after_json: toEntityPayload(pLiving),
            },
            {
              entity_type: 'event',
              entity_id: evtLiving.id,
              slug: null,
              action: 'create',
              expected_parent_revision_id: null,
              summary: 'Seed living event',
              has_primary_source: false,
              before_json: null,
              after_json: toEntityPayload(evtLiving),
            },
            {
              entity_type: 'media',
              entity_id: 'med_pod_soft_deleted',
              slug: null,
              action: 'create',
              expected_parent_revision_id: null,
              summary: 'Seed living media before soft-delete',
              has_primary_source: false,
              before_json: null,
              after_json: {
                id: 'med_pod_soft_deleted',
                kind: 'audio',
                file: '/media/pod-audio-soft-deleted.mp3',
                poster_url: '/media/pod-art-soft-deleted.jpg',
                caption: 'Living audio',
                person_ids: [pLiving.id],
              },
            },
            {
              entity_type: 'media',
              entity_id: 'med_pod_event_linked',
              slug: null,
              action: 'create',
              expected_parent_revision_id: null,
              summary: 'Seed event-linked audio',
              has_primary_source: false,
              before_json: null,
              after_json: {
                id: 'med_pod_event_linked',
                kind: 'audio',
                file: '/media/pod-audio-event.mp3',
                caption: 'Event audio',
                event_id: evtLiving.id,
              },
            },
          ],
        });

        // Update living person portrait so pod-art-historical-portrait.jpg is historical and pod-art-active-portrait.jpg is active;
        // soft-delete med_pod_soft_deleted.
        const currentLiving = await seedRepo.getEntity('person', pLiving.id);
        const currentMedia = await seedRepo.getEntity('media', 'med_pod_soft_deleted');
        if (!currentLiving || 'edge' in currentLiving || !currentMedia || 'edge' in currentMedia) {
          throw new Error('Expected seeded entities');
        }
        await seedRepo.commitAtomicMutations({
          batch_id: null,
          author,
          nowIso: '2026-06-01T12:05:00.000Z',
          operations: [
            {
              entity_type: 'person',
              entity_id: pLiving.id,
              slug: pLiving.slug,
              action: 'update',
              expected_parent_revision_id: currentLiving.current_revision_id,
              summary: 'Swap living portrait',
              has_primary_source: false,
              before_json: currentLiving.data,
              after_json: { ...currentLiving.data, portrait_url: '/media/pod-art-active-portrait.jpg' },
            },
            {
              entity_type: 'media',
              entity_id: 'med_pod_soft_deleted',
              slug: null,
              action: 'delete',
              soft_delete: true,
              expected_parent_revision_id: currentMedia.current_revision_id,
              summary: 'Soft-delete living media',
              has_primary_source: false,
              before_json: currentMedia.data,
              after_json: null,
            },
          ],
        });

        // Insert a malformed media row referencing pod-audio-malformed.mp3 & pod-art-malformed.jpg
        const malformedPayload = JSON.stringify({
          id: 'med_pod_malformed',
          file: '/media/pod-audio-malformed.mp3',
          thumb_file: '/media/pod-art-malformed.jpg',
        });
        await rawDb
          .prepare(
            `INSERT INTO entities (entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at)
             VALUES ('media', 'med_pod_malformed', NULL, ?, 1, 0, NULL, ?)`
          )
          .bind(malformedPayload, clock.nowIso())
          .run();
        if (mode === 'indexed') {
          await rawDb
            .prepare(
              `INSERT OR IGNORE INTO media_url_references (media_url, source_kind, entity_id, linked_person_id, linked_event_id, is_malformed)
               VALUES ('/media/pod-audio-malformed.mp3', 'media_malformed', 'med_pod_malformed', NULL, NULL, 1),
                      ('/media/pod-art-malformed.jpg', 'media_malformed', 'med_pod_malformed', NULL, NULL, 1)`
            )
            .run();
        }

        // Seed media blobs: 30 eligible un-sized episodes + 3 living-linked episodes + 120 safe chapter artworks + 5 living-linked artworks
        const mediaStore = new InMemoryMediaStore();
        const audioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 1, 2, 3, 4, 5, 6, 7, 8]);
        const imgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
        const sha = asSha256Hex('c'.repeat(64));

        const manifestStories: Array<Record<string, unknown>> = [];
        const storyDocs = new Map<string, Record<string, unknown>>();

        for (let i = 0; i < 30; i += 1) {
          const epId = `doc-ep-${i}`;
          const slug = `sidney-ep-${i}`;
          const audioKey = `pod-audio-${i}.mp3`;
          await mediaStore.put({
            key: `media/${audioKey}`,
            body: audioBytes.buffer,
            contentType: 'audio/mpeg',
            sha256: sha,
          });
          const beats: Array<Record<string, unknown>> = [];
          for (let b = 0; b < 4; b += 1) {
            const artKey = `pod-art-${i}-${b}.jpg`;
            await mediaStore.put({
              key: `media/${artKey}`,
              body: imgBytes.buffer,
              contentType: 'image/jpeg',
              sha256: sha,
            });
            beats.push({
              id: `b-${i}-${b}`,
              title: `Chapter ${b + 1}`,
              startMs: b * 5000,
              durationMs: 5000,
              narration: `Narration ${i}-${b}`,
              caption: `Caption ${i}-${b}`,
              media: { asset: `/media/${artKey}`, alt: `Art ${i}-${b}` },
              citationIds: [],
            });
          }
          // Attach all 5 living-linked artwork variants to episode 0 so they must be stripped
          if (i === 0) {
            const livingArts = [
              'pod-art-active-portrait.jpg',
              'pod-art-historical-portrait.jpg',
              'pod-art-soft-deleted.jpg',
              'pod-art-event.jpg',
              'pod-art-malformed.jpg',
            ];
            for (const [idx, artKey] of livingArts.entries()) {
              await mediaStore.put({
                key: `media/${artKey}`,
                body: imgBytes.buffer,
                contentType: 'image/jpeg',
                sha256: sha,
              });
              beats.push({
                id: `b-living-${idx}`,
                title: `Living Art ${idx}`,
                startMs: (4 + idx) * 5000,
                durationMs: 5000,
                narration: 'Beat',
                caption: 'Beat',
                media: { asset: `/media/${artKey}`, alt: 'Living' },
                citationIds: [],
              });
            }
          }
          manifestStories.push({
            id: epId,
            slug,
            personId: pDeceased.id,
            personName: 'Sidney Jones',
            title: `Episode ${i}`,
            summary: `Summary ${i}`,
            format: 'documentary',
            beatCount: beats.length,
            durationMs: beats.length * 5000,
            citationCount: 0,
            publishedAt: '2026-05-25T12:00:00.000Z',
          });
          storyDocs.set(`/stories/${slug}.story.json`, {
            schemaVersion: 1,
            id: epId,
            slug,
            personId: pDeceased.id,
            personName: 'Sidney Jones',
            title: `Episode ${i}`,
            summary: `Summary ${i}`,
            publishedAt: '2026-05-25T12:00:00.000Z',
            citations: [],
            format: 'documentary',
            aspectRatio: '16:9',
            audio: { asset: `/media/${audioKey}`, durationMs: beats.length * 5000 },
            beats,
          });
        }

        // Add 3 episodes whose audio blobs are living-linked (soft-deleted, event-linked, malformed)
        const blockedAudioFixtures = [
          { id: 'doc-blocked-soft', slug: 'blocked-soft', audioKey: 'pod-audio-soft-deleted.mp3' },
          { id: 'doc-blocked-event', slug: 'blocked-event', audioKey: 'pod-audio-event.mp3' },
          { id: 'doc-blocked-mal', slug: 'blocked-mal', audioKey: 'pod-audio-malformed.mp3' },
        ];
        for (const blocked of blockedAudioFixtures) {
          await mediaStore.put({
            key: `media/${blocked.audioKey}`,
            body: audioBytes.buffer,
            contentType: 'audio/mpeg',
            sha256: sha,
          });
          manifestStories.push({
            id: blocked.id,
            slug: blocked.slug,
            personId: pDeceased.id,
            personName: 'Sidney Jones',
            title: `Blocked ${blocked.id}`,
            summary: 'Must be excluded',
            format: 'documentary',
            beatCount: 1,
            durationMs: 5000,
            citationCount: 0,
            publishedAt: '2026-05-25T12:00:00.000Z',
          });
          storyDocs.set(`/stories/${blocked.slug}.story.json`, {
            schemaVersion: 1,
            id: blocked.id,
            slug: blocked.slug,
            personId: pDeceased.id,
            personName: 'Sidney Jones',
            title: `Blocked ${blocked.id}`,
            summary: 'Must be excluded',
            publishedAt: '2026-05-25T12:00:00.000Z',
            citations: [],
            format: 'documentary',
            aspectRatio: '16:9',
            audio: { asset: `/media/${blocked.audioKey}`, durationMs: 5000 },
            beats: [
              {
                id: 'b-0',
                title: 'Opening',
                startMs: 0,
                durationMs: 5000,
                narration: 'Opening',
                caption: 'Opening',
                citationIds: [],
              },
            ],
          });
        }

        // Create a fresh cold D1Database wrapper so WeakMap caches start completely empty.
        const stmtSql = new WeakMap<object, string>();
        let batchCalls = 0;
        let livingFullSqlCalls = 0;
        const wrapStmt = (stmt: ReturnType<D1Database['prepare']>, sql: string) => {
          stmtSql.set(stmt as unknown as object, sql);
          const wrapped = {
            bind: (...values: unknown[]) => wrapStmt(stmt.bind(...values), sql),
            first: <T = unknown>() => stmt.first<T>(),
            all: <T = unknown>() => stmt.all<T>(),
            run: () => stmt.run(),
            __raw: stmt,
          };
          stmtSql.set(wrapped, sql);
          return wrapped as unknown as ReturnType<D1Database['prepare']>;
        };
        const coldDb: D1Database = {
          prepare: (sql) => wrapStmt(rawDb.prepare(sql), sql),
          batch: async (statements) => {
            batchCalls += 1;
            const rawStmts = statements.map((s) => {
              const sql = stmtSql.get(s as unknown as object) ?? '';
              if (isLivingFullSql(sql)) {
                livingFullSqlCalls += 1;
              }
              return ((s as unknown as { __raw?: unknown }).__raw ?? s) as ReturnType<D1Database['prepare']>;
            });
            return rawDb.batch(rawStmts);
          },
          exec: (query) => rawDb.exec(query),
        };

        const coldRepo = createD1ArchiveRepository(coldDb, { clock });
        const manifest = {
          version: 1,
          updatedAt: '2026-06-01T12:00:00.000Z',
          stories: manifestStories,
        };
        const server = createKinloomServer({
          siteConfig: TEST_SITE_CONFIG,
          ports: {
            repository: coldRepo,
            mediaStore,
            bundleCache: new InMemoryIncrementalBundleCache(TEST_SITE_CONFIG, clock),
            authProvider: new FakeAuthProvider(),
            emailSender: new InMemoryEmailSender(),
            discussionStore: new InMemoryDiscussionStore(),
            userOnboardingStore: new InMemoryUserOnboardingStore(),
            clock,
            assetHandler: {
              async fetch(req: Request): Promise<Response> {
                const p = new URL(req.url).pathname;
                if (p === '/stories/stories-manifest.json') {
                  return new Response(JSON.stringify(manifest), { status: 200 });
                }
                const doc = storyDocs.get(p);
                if (doc) {
                  return new Response(JSON.stringify(doc), { status: 200 });
                }
                return new Response('Not Found', { status: 404 });
              },
            },
          },
          sessionSecret: 'test-podcast-d1-secret-0123456789abcdef',
          mode: 'public',
        });

        const startMs = performance.now();
        const feedRes = await server.fetch(new Request('https://archive.example.org/api/podcast/feed.xml'));
        const hydrationMs = performance.now() - startMs;

        expect(feedRes.status).toBe(200);
        expect(Number.isFinite(hydrationMs) && hydrationMs >= 0).toBe(true);
        const xml = await feedRes.text();

        // All 30 deceased episodes appear; all 3 living-linked audio episodes are excluded.
        for (let i = 0; i < 30; i += 1) {
          expect(xml).toContain(`pod-audio-${i}.mp3`);
        }
        expect(xml).not.toContain('pod-audio-soft-deleted.mp3');
        expect(xml).not.toContain('pod-audio-event.mp3');
        expect(xml).not.toContain('pod-audio-malformed.mp3');

        // Living-linked chapter artworks are stripped from chapters JSON and 404 on /api/podcast/image/*.
        const chapRes = await server.fetch(
          new Request('https://archive.example.org/api/podcast/chapters/doc-ep-0.json')
        );
        expect(chapRes.status).toBe(200);
        const chapBody = await chapRes.text();
        expect(chapBody).toContain('pod-art-0-0.jpg');
        for (const blockedArt of [
          'pod-art-active-portrait.jpg',
          'pod-art-historical-portrait.jpg',
          'pod-art-soft-deleted.jpg',
          'pod-art-event.jpg',
          'pod-art-malformed.jpg',
        ]) {
          expect(chapBody).not.toContain(blockedArt);
          const imgRes = await server.fetch(
            new Request(`https://archive.example.org/api/podcast/image/${blockedArt}`)
          );
          expect(imgRes.status).toBe(404);
        }

        if (mode === 'indexed') {
          // Cold hydration for 30 un-sized episodes + 120 chapter artworks must run <= 2 D1 batches and <= 1 LIVING_FULL_SQL scan.
          expect(batchCalls).toBeLessThanOrEqual(2);
          expect(livingFullSqlCalls).toBeLessThanOrEqual(1);
        }

        // Direct findMediaUrlsLinkedToLiving parity check (with and without pre-resolved livingPersonIds).
        const probeUrls = [
          'media/pod-art-active-portrait.jpg',
          '/media/pod-art-historical-portrait.jpg',
          'pod-art-soft-deleted.jpg',
          '/media/pod-art-event.jpg',
          '/media/pod-art-malformed.jpg',
          '/media/pod-audio-soft-deleted.mp3',
          '/media/pod-audio-event.mp3',
          '/media/pod-audio-malformed.mp3',
          '/media/pod-art-0-0.jpg',
          '/media/pod-audio-0.mp3',
        ];
        const expectedLiving = [
          '/media/pod-art-active-portrait.jpg',
          '/media/pod-art-event.jpg',
          '/media/pod-art-historical-portrait.jpg',
          '/media/pod-art-malformed.jpg',
          '/media/pod-art-soft-deleted.jpg',
          '/media/pod-audio-event.mp3',
          '/media/pod-audio-malformed.mp3',
          '/media/pod-audio-soft-deleted.mp3',
        ];
        const foundCombined = await coldRepo.findMediaUrlsLinkedToLiving!(probeUrls);
        expect([...foundCombined].sort()).toEqual(expectedLiving);
        const livingIds = await coldRepo.getLivingPersonIds();
        const foundWithIds = await coldRepo.findMediaUrlsLinkedToLiving!(probeUrls, livingIds);
        expect([...foundWithIds].sort()).toEqual(expectedLiving);
        expect([...(await coldRepo.findMediaUrlsLinkedToLiving!(probeUrls, new Set()))]).toEqual([]);
      } finally {
        await mf.dispose();
      }
    };

    await runScenario('indexed');
    await runScenario('legacy');
  });

  it('enforces living-only place media blocking across pre-0022 legacy scan, 0015+0019->0022 upgrade backfill, and post-0022 indexed lookups', async () => {
    const additiveValidation = validateAdditiveMigrationSql(PLACE_MEDIA_URL_REFERENCES_MIGRATION_SQL);
    expect(additiveValidation.ok).toBe(true);

    const mf = createMiniflareWorker({
      d1Databases: { DB: 'living-place-media-d1-test' },
    });

    try {
      const db = (await mf.getD1Database('DB')) as unknown as D1Database;

      // Simulate an existing production database that has already completed 0015 + 0019 backfill
      // BEFORE migration 0022 is applied.
      await applySqlScript(db, INITIAL_MIGRATION_SQL);
      await applySqlScript(db, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(db, REVISION_BATCHES_MIGRATION_SQL);
      await applySqlScript(db, MEDIA_URL_REFERENCES_MIGRATION_SQL);
      await applySqlScript(db, PORTRAIT_MEDIA_LINKS_MIGRATION_SQL);
      await applySqlScript(db, BACKFILL_ENTITY_CURSORS_MIGRATION_SQL);

      const now = '2026-01-15T12:00:00.000Z';
      let nextRevId = 1;
      const insertEntity = async (
        entityType: string,
        entityId: string,
        dataJson: string,
        deletedAt: string | null = null
      ): Promise<void> => {
        const revId = nextRevId++;
        await db
          .prepare(
            `INSERT INTO entities (
               entity_type, entity_id, slug, data_json, current_revision_id, has_primary_source, deleted_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
          )
          .bind(entityType, entityId, entityId, dataJson, revId, deletedAt, now)
          .run();
      };

      const makePlace = (id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
        id,
        slug: id,
        name: id,
        full_name: `${id}, Oregon`,
        place_type: 'homestead',
        parent_id: null,
        lat: 45.5,
        lng: -122.6,
        ...overrides,
      });

      // Living person + deceased person
      const livingPerson = createSyntheticHistoricalPerson({
        id: 'p-living',
        slug: 'riley-jones',
        full_name: 'Riley Jones',
        given_name: 'Riley',
        surname: 'Jones',
        birth_edtf: '1992-04-10',
        death_edtf: '',
        is_living: true,
        portrait_url: '/media/riley-portrait.jpg',
      });
      await insertEntity(
        'person',
        'p-living',
        JSON.stringify({ ...livingPerson, primary_place_id: 'pl-living-primary' })
      );
      const deceasedPerson = createSyntheticHistoricalPerson({
        id: 'p-deceased',
        slug: 'arthur-jones',
        full_name: 'Arthur Jones',
        given_name: 'Arthur',
        surname: 'Jones',
        birth_edtf: '1880-01-01',
        death_edtf: '1950-06-01',
        is_living: false,
      });
      await insertEntity(
        'person',
        'p-deceased',
        JSON.stringify({ ...deceasedPerson, primary_place_id: 'pl-historical' })
      );

      // Places:
      // 1. Living-only active place (referenced via living person's primary_place_id)
      await insertEntity(
        'place',
        'pl-living-primary',
        JSON.stringify(
          makePlace('pl-living-primary', {
            name: 'Riley Home',
            photo_url: '/media/place-living-primary.jpg',
            sources: [
              { source_id: 'src-deed', confidence: 'high', scan_url: '/sources/place-living-deed.pdf' },
            ],
          })
        )
      );
      // 2. Living-only soft-deleted place (referenced via living residence event)
      await insertEntity(
        'place',
        'pl-living-soft-deleted',
        JSON.stringify(
          makePlace('pl-living-soft-deleted', {
            name: 'Riley Former Home',
            photo_url: '/media/place-living-soft-deleted.jpg',
          })
        ),
        now
      );
      await insertEntity(
        'event',
        'ev-living-soft-deleted-place',
        JSON.stringify(
          createSyntheticEvent({
            id: 'ev-living-soft-deleted-place',
            title: 'Living former residence',
            place_id: 'pl-living-soft-deleted',
            participants: [{ person_id: 'p-living', role: 'resident' }],
          })
        )
      );
      // 3. Living-only place whose current row cleared photo_url, but historical revision holds it
      const revPlaceCurrent = makePlace('pl-living-rev', { name: 'Riley Event Venue' });
      const revPlaceBefore = makePlace('pl-living-rev', {
        name: 'Riley Event Venue',
        photo_url: '/media/place-living-rev-only.jpg',
      });
      await insertEntity('place', 'pl-living-rev', JSON.stringify(revPlaceCurrent));
      await db
        .prepare(
          `INSERT INTO revisions (
             entity_type, entity_id, parent_revision_id, action,
             author_id, author_name, author_type, summary, has_primary_source,
             before_json, after_json, created_at
           ) VALUES ('place', 'pl-living-rev', NULL, 'create', 'steward@example.org', 'Steward', 'human', 'seed rev place', 1, NULL, ?, ?)`
        )
        .bind(JSON.stringify(revPlaceBefore), now)
        .run();
      await db
        .prepare(
          `INSERT INTO revisions (
             entity_type, entity_id, parent_revision_id, action,
             author_id, author_name, author_type, summary, has_primary_source,
             before_json, after_json, created_at
           ) VALUES ('place', 'pl-living-rev', 1, 'update', 'steward@example.org', 'Steward', 'human', 'clear photo', 1, ?, ?, ?)`
        )
        .bind(JSON.stringify(revPlaceBefore), JSON.stringify(revPlaceCurrent), now)
        .run();
      await insertEntity(
        'event',
        'ev-living-place',
        JSON.stringify(
          createSyntheticEvent({
            id: 'ev-living-place',
            title: 'Living residence event',
            place_id: 'pl-living-rev',
            participants: [{ person_id: 'p-living', role: 'resident' }],
          })
        )
      );
      // 4. Malformed place payload (valid JSON failing PlaceSchema -> fail closed)
      await insertEntity(
        'place',
        'pl-malformed',
        JSON.stringify({
          id: 'pl-malformed',
          photo_url: '/media/place-malformed.jpg',
          sources: [{ scan_url: '/sources/place-malformed.pdf' }],
        })
      );
      // 5. Historical deceased-only place (public)
      await insertEntity(
        'place',
        'pl-historical',
        JSON.stringify(
          makePlace('pl-historical', {
            name: 'Old Homestead',
            photo_url: '/media/place-historical.jpg',
            sources: [
              {
                source_id: 'src-census',
                confidence: 'high',
                scan_url: '/sources/place-historical-census.pdf',
              },
            ],
          })
        )
      );
      // 6. Shared place (referenced by both living and deceased narratives) -> public
      await insertEntity(
        'place',
        'pl-shared',
        JSON.stringify(
          makePlace('pl-shared', {
            name: 'Shared Town',
            place_type: 'town',
            photo_url: '/media/place-shared.jpg',
          })
        )
      );
      await insertEntity(
        'narrative',
        'nar-living',
        JSON.stringify({
          id: 'nar-living',
          slug: 'living-note',
          title: 'Living Note',
          kind: 'family_story',
          body_md: 'Living story',
          person_ids: ['p-living'],
          place_ids: ['pl-shared'],
          event_ids: [],
          sources: [],
        })
      );
      await insertEntity(
        'narrative',
        'nar-deceased',
        JSON.stringify({
          id: 'nar-deceased',
          slug: 'historical-note',
          title: 'Historical Note',
          kind: 'family_story',
          body_md: 'Historical story',
          person_ids: ['p-deceased'],
          place_ids: ['pl-shared'],
          event_ids: [],
          sources: [],
        })
      );
      // 7. Ancestor place retained via deceased child place -> public
      await insertEntity(
        'place',
        'pl-ancestor',
        JSON.stringify(
          makePlace('pl-ancestor', {
            name: 'Ancestor County',
            place_type: 'county',
            photo_url: '/media/place-ancestor.jpg',
          })
        )
      );
      await insertEntity(
        'place',
        'pl-child-historical',
        JSON.stringify(
          makePlace('pl-child-historical', {
            name: 'Child Parish',
            place_type: 'town',
            parent_id: 'pl-ancestor',
          })
        )
      );
      await insertEntity(
        'event',
        'ev-living-ancestor',
        JSON.stringify(
          createSyntheticEvent({
            id: 'ev-living-ancestor',
            title: 'Living ancestor county visit',
            place_id: 'pl-ancestor',
            participants: [{ person_id: 'p-living', role: 'resident' }],
          })
        )
      );
      await insertEntity(
        'event',
        'ev-deceased-child',
        JSON.stringify(
          createSyntheticEvent({
            id: 'ev-deceased-child',
            title: 'Deceased birth in child parish',
            place_id: 'pl-child-historical',
            participants: [{ person_id: 'p-deceased', role: 'subject' }],
          })
        )
      );
      // 8. Standalone gazetteer place (no references) -> public
      await insertEntity(
        'place',
        'pl-standalone',
        JSON.stringify(
          makePlace('pl-standalone', {
            name: 'Gazetteer Region',
            place_type: 'town',
            photo_url: '/media/place-standalone.jpg',
          })
        )
      );

      // Mark pre-0022 backfill as complete with only non-place reference rows populated.
      await db
        .prepare(
          `INSERT INTO media_url_references (media_url, source_kind, entity_id, linked_person_id, linked_event_id, is_malformed)
           VALUES (?, 'person_portrait', 'p-living', 'p-living', NULL, 0)`
        )
        .bind('/media/riley-portrait.jpg')
        .run();
      await db
        .prepare(
          `INSERT INTO media_url_references_meta (id, backfilled_revision_id, backfill_complete, updated_at)
           VALUES (1, 2, 1, ?)`
        )
        .bind(now)
        .run();

      const blockedUrls = [
        '/media/riley-portrait.jpg',
        '/media/place-living-primary.jpg',
        '/sources/place-living-deed.pdf',
        '/media/place-living-soft-deleted.jpg',
        '/media/place-living-rev-only.jpg',
        '/media/place-malformed.jpg',
        '/sources/place-malformed.pdf',
      ];
      const allowedUrls = [
        '/media/place-historical.jpg',
        '/sources/place-historical-census.pdf',
        '/media/place-shared.jpg',
        '/media/place-ancestor.jpg',
        '/media/place-standalone.jpg',
      ];

      // Phase 1: Pre-0022 database falls back cleanly to the legacy scan (detecting missing 0022 schema).
      const pre0022Repo = createD1ArchiveRepository(db);
      const livingIds = await pre0022Repo.getLivingPersonIds();
      expect([...livingIds]).toEqual(['p-living']);
      for (const url of blockedUrls) {
        expect(
          await pre0022Repo.isMediaUrlLinkedToLivingPerson!(url, livingIds),
          `pre-0022 should block ${url}`
        ).toBe(true);
      }
      for (const url of allowedUrls) {
        expect(
          await pre0022Repo.isMediaUrlLinkedToLivingPerson!(url, livingIds),
          `pre-0022 should allow ${url}`
        ).toBe(false);
      }
      const pre0022Batch = await pre0022Repo.findMediaUrlsLinkedToLiving!([...blockedUrls, ...allowedUrls]);
      expect([...pre0022Batch].sort()).toEqual([...blockedUrls].sort());

      // Phase 2: Apply additive migration 0022 on top of the already-backfilled 0015+0019 database.
      await applySqlScript(db, PLACE_MEDIA_URL_REFERENCES_MIGRATION_SQL);
      const metaBeforePlaceBackfill = await db
        .prepare(
          `SELECT backfill_complete, place_backfill_complete FROM media_url_references_meta WHERE id = 1`
        )
        .first<{ backfill_complete: number; place_backfill_complete: number }>();
      expect(metaBeforePlaceBackfill).toEqual({ backfill_complete: 1, place_backfill_complete: 0 });

      // Run resumable place-only backfill across bounded calls (should converge and preserve existing rows).
      let backfillResult = await backfillMediaUrlReferences(db, {
        batchSize: 2,
        maxBatches: 1,
        nowIso: now,
      });
      let backfillCalls = 1;
      while (!backfillResult.complete && backfillCalls < 20) {
        backfillResult = await backfillMediaUrlReferences(db, {
          batchSize: 2,
          maxBatches: 1,
          nowIso: now,
        });
        backfillCalls += 1;
      }
      expect(backfillResult.complete).toBe(true);
      expect(backfillCalls).toBeGreaterThan(1);

      const metaAfterPlaceBackfill = await db
        .prepare(
          `SELECT backfill_complete, place_backfill_complete FROM media_url_references_meta WHERE id = 1`
        )
        .first<{ backfill_complete: number; place_backfill_complete: number }>();
      expect(metaAfterPlaceBackfill).toEqual({ backfill_complete: 1, place_backfill_complete: 1 });

      // Phase 3: Post-0022 indexed lookups enforce identical living-only place media privacy.
      let batchCalls = 0;
      const countingDb = new Proxy(db, {
        get(target, prop, receiver) {
          if (prop === 'batch') {
            return (statements: Parameters<D1Database['batch']>[0]) => {
              batchCalls += 1;
              return target.batch(statements);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const post0022Repo = createD1ArchiveRepository(countingDb);

      // Hot-path check: looking up a non-place URL uses a single D1 batch and does NOT load livingOnlyPlaceIds.
      batchCalls = 0;
      expect(await post0022Repo.isMediaUrlLinkedToLiving!('/media/riley-portrait.jpg')).toBe(true);
      expect(batchCalls).toBe(1);

      for (const url of blockedUrls) {
        expect(
          await post0022Repo.isMediaUrlLinkedToLivingPerson!(url, livingIds),
          `post-0022 should block ${url}`
        ).toBe(true);
      }
      for (const url of allowedUrls) {
        expect(
          await post0022Repo.isMediaUrlLinkedToLivingPerson!(url, livingIds),
          `post-0022 should allow ${url}`
        ).toBe(false);
      }
      const post0022Batch = await post0022Repo.findMediaUrlsLinkedToLiving!([...blockedUrls, ...allowedUrls]);
      expect([...post0022Batch].sort()).toEqual([...blockedUrls].sort());
    } finally {
      await mf.dispose();
    }
  });
});
