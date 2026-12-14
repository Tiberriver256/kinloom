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
  FixedClock,
  InMemoryIncrementalBundleCache,
  InMemoryMediaStore,
  KinloomHttpError,
  MediaService,
  WikiWriteService,
} from '@kinloom/server';
import { createSyntheticEvent, createSyntheticHistoricalPerson } from '@kinloom/server/testing';
import { Miniflare } from 'miniflare';
import { describe, expect, it } from 'vitest';
import type { D1Database } from '../../types.js';
import { validateAdditiveMigrationSql } from '../cloudflareWorkersSelfUpdate.js';
import { createD1ArchiveRepository } from '../d1Repository.js';
import {
  backfillMediaUrlReferences,
  dedupeMediaUrlReferenceRows,
  evaluateMediaUrlReferenceRows,
  extractMediaUrlReferenceRows,
} from './mediaUrlReferences.js';
import { getD1SchemaCapability } from './schemaCapabilities.js';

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
  resolve(THIS_DIR, '../../../migrations/0014_media_url_references.sql'),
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

  it('uses indexed media_url_references without scanning revisions and runs MediaService.getMedia in 1 D1 round-trip', async () => {
    expect(validateAdditiveMigrationSql(MEDIA_URL_REFERENCES_MIGRATION_SQL).ok).toBe(true);

    const mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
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

      const clock = new FixedClock('2026-06-01T12:00:00.000Z');
      const repo = createD1ArchiveRepository(db, { clock });
      const mediaStore = new InMemoryMediaStore();
      const pngBody = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
      const dummySha = asSha256Hex('a'.repeat(64));
      await mediaStore.put({
        key: 'media/idx-active.png',
        body: pngBody,
        contentType: 'image/png',
        sha256: dummySha,
      });
      await mediaStore.put({
        key: 'media/idx-deceased.png',
        body: pngBody,
        contentType: 'image/png',
        sha256: dummySha,
      });
      await mediaStore.put({
        key: 'media/idx-event.png',
        body: pngBody,
        contentType: 'image/png',
        sha256: dummySha,
      });
      await mediaStore.put({
        key: 'media/idx-historical-portrait.png',
        body: pngBody,
        contentType: 'image/png',
        sha256: dummySha,
      });
      await mediaStore.put({
        key: 'media/idx-historical-thumb.png',
        body: pngBody,
        contentType: 'image/png',
        sha256: dummySha,
      });
      await mediaStore.put({
        key: 'sources/idx-living-doc.pdf',
        body: pngBody,
        contentType: 'application/pdf',
        sha256: dummySha,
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

      // Soft-delete med_idx_deleted, mark p_idx_corr living (stripping portraits), and add p_idx_corr to evt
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
    const mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: { DB: 'living-media-malformed-db' },
    });

    try {
      const db = (await mf.getD1Database('DB')) as unknown as D1Database;
      await applySqlScript(db, INITIAL_MIGRATION_SQL);
      await applySqlScript(db, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(db, REVISION_BATCHES_MIGRATION_SQL);
      await applySqlScript(db, MEDIA_URL_REFERENCES_MIGRATION_SQL);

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

  it('falls back safely when backfill is incomplete, resumes watermark backfill cleanly, and is idempotent', async () => {
    const mf = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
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

      // Step 1: Provision pre-0014 archive and populate historical entities + revisions
      await applySqlScript(db, INITIAL_MIGRATION_SQL);
      await applySqlScript(db, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(db, REVISION_BATCHES_MIGRATION_SQL);

      const clock = new FixedClock('2026-06-01T12:00:00.000Z');
      const preRepo = createD1ArchiveRepository(db, { clock });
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

      const seedCommit = await preRepo.commitAtomicMutations({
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
            summary: 'Create living person before 0014',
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
            summary: 'Create deceased person before 0014',
            has_primary_source: true,
            before_json: null,
            after_json: toEntityPayload(pDec),
          },
          {
            entity_type: 'media',
            entity_id: 'med_bf_liv',
            slug: null,
            action: 'create',
            expected_parent_revision_id: null,
            summary: 'Create living media before 0014',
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
            summary: 'Create malformed media before 0014',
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
            summary: 'Create deceased media before 0014',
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

      // Step 2: Apply 0014 migration on existing populated DB (backfill not yet run)
      await applySqlScript(db, MEDIA_URL_REFERENCES_MIGRATION_SQL);

      // Use a fresh wrapper object to simulate a fresh isolate checking capability after migration
      const postDb: D1Database = {
        prepare: (query) => {
          preparedQueries.push(query);
          return rawDb.prepare(query);
        },
        batch: (statements) => rawDb.batch(statements),
        exec: (query) => rawDb.exec(query),
      };
      const postRepo = createD1ArchiveRepository(postDb, { clock });

      // Before backfill completes, reads must fall back safely and protect all pre-existing living media
      expect(await postRepo.isMediaUrlLinkedToLiving!('/media/bf-portrait.png')).toBe(true);
      expect(await postRepo.isMediaUrlLinkedToLiving!('/media/bf-living.png')).toBe(true);
      expect(await postRepo.isMediaUrlLinkedToLiving!('/media/bf-malformed.png')).toBe(true);
      expect(await postRepo.isMediaUrlLinkedToLiving!('/media/bf-deceased.png')).toBe(false);
      expect(getD1SchemaCapability(postDb, 'mediaUrlReferences')).toBe(false);

      // Step 3: Run partial watermark backfill (1 revision at a time)
      const partial = await backfillMediaUrlReferences(postDb, {
        batchSize: 1,
        maxBatches: 1,
        nowIso: clock.nowIso(),
      });
      expect(partial.complete).toBe(false);
      expect(partial.revisionsScanned).toBe(1);
      expect(partial.backfilledRevisionId).toBeGreaterThan(0);

      // Step 4: Resume backfill to completion
      const completed = await backfillMediaUrlReferences(postDb, {
        batchSize: 2,
        nowIso: clock.nowIso(),
      });
      expect(completed.complete).toBe(true);
      expect(completed.revisionsScanned).toBeGreaterThan(0);
      expect(completed.entitiesScanned).toBeGreaterThan(0);
      expect(getD1SchemaCapability(postDb, 'mediaUrlReferences')).toBe(true);

      // Step 5: Re-running backfill is strictly idempotent
      const rerun = await backfillMediaUrlReferences(postDb, { nowIso: clock.nowIso() });
      expect(rerun.complete).toBe(true);
      expect(rerun.revisionsScanned).toBe(0);
      expect(rerun.entitiesScanned).toBe(0);
      expect(rerun.referencesInserted).toBe(0);

      // Step 6: After backfill, indexed lookups return exact results without scanning `revisions`
      const livingIds = await postRepo.getLivingPersonIds();
      preparedQueries.length = 0;
      expect(await postRepo.isMediaUrlLinkedToLivingPerson!('/media/bf-portrait.png', livingIds)).toBe(true);
      expect(await postRepo.isMediaUrlLinkedToLivingPerson!('/media/bf-living.png', livingIds)).toBe(true);
      expect(await postRepo.isMediaUrlLinkedToLivingPerson!('/media/bf-malformed.png', livingIds)).toBe(true);
      expect(await postRepo.isMediaUrlLinkedToLivingPerson!('/media/bf-deceased.png', livingIds)).toBe(false);
      expect(preparedQueries.filter((sql) => /\bFROM\s+revisions\b/i.test(sql))).toEqual([]);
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

    expect(evaluateMediaUrlReferenceRows(malformedRows, new Set(['p_any']))).toBe(true);
    expect(evaluateMediaUrlReferenceRows(malformedRows, new Set())).toBe(false);
    expect(evaluateMediaUrlReferenceRows(personRows, new Set(['p_1']))).toBe(true);
    expect(evaluateMediaUrlReferenceRows(personRows, new Set(['p_other']))).toBe(false);
  });
});
