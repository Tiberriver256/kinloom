import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  asBatchId,
  asRevisionId,
  type BatchSubmission,
  type ChangeKind,
  type EntityPayload,
  type Place,
  type RawEvent,
  type RawPerson,
  type SourceRecord,
} from '@kinloom/core';
import {
  BundleReadService,
  createInMemoryServerPorts,
  KinloomHttpError,
  readStreamToBytes,
  WikiWriteService,
} from '@kinloom/server';
import { createSyntheticSiteConfig } from '@kinloom/server/testing';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createD1ArchiveRepository,
  type D1Database,
  type R2Bucket,
  R2IncrementalPatchBundleCache,
} from './index.js';
import { createMiniflareWorker } from './testing/createMiniflareWorker.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const INITIAL_MIGRATION_SQL = readFileSync(resolve(THIS_DIR, '../migrations/0001_initial.sql'), 'utf8');
const STEWARD_REVIEWS_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../migrations/0007_steward_reviews.sql'),
  'utf8'
);
const REVISION_BATCHES_MIGRATION_SQL = readFileSync(
  resolve(THIS_DIR, '../migrations/0011_revision_batches.sql'),
  'utf8'
);
const REPO_DIFF_SEED = 20261128;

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

type OpSpec =
  | { kind: 'upsert_person'; slot: number; birthYear: number; isLiving: boolean }
  | { kind: 'upsert_place'; slot: number }
  | { kind: 'upsert_source'; slot: number }
  | { kind: 'upsert_event'; slot: number; year: number }
  | { kind: 'delete_and_restore_person'; slot: number }
  | { kind: 'conflict_update_person'; slot: number }
  | { kind: 'revert_last_batch' };

const opSpecArb: fc.Arbitrary<OpSpec> = fc.oneof(
  fc.record({
    kind: fc.constant('upsert_person' as const),
    slot: fc.integer({ min: 1, max: 3 }),
    birthYear: fc.integer({ min: 1845, max: 1995 }),
    isLiving: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant('upsert_place' as const),
    slot: fc.integer({ min: 1, max: 2 }),
  }),
  fc.record({
    kind: fc.constant('upsert_source' as const),
    slot: fc.integer({ min: 1, max: 2 }),
  }),
  fc.record({
    kind: fc.constant('upsert_event' as const),
    slot: fc.integer({ min: 1, max: 2 }),
    year: fc.integer({ min: 1875, max: 1935 }),
  }),
  fc.record({
    kind: fc.constant('delete_and_restore_person' as const),
    slot: fc.integer({ min: 1, max: 3 }),
  }),
  fc.record({
    kind: fc.constant('conflict_update_person' as const),
    slot: fc.integer({ min: 1, max: 3 }),
  }),
  fc.record({
    kind: fc.constant('revert_last_batch' as const),
  })
);

function makePerson(slot: number, birthYear: number, isLiving: boolean, revLabel: string): RawPerson {
  const living = isLiving || birthYear > 1925;
  return {
    id: `per_diff_${slot}`,
    slug: `diff-person-${slot}`,
    full_name: `Alder${slot} ${revLabel}`,
    given_name: `Alder${slot}`,
    surname: revLabel,
    alt_names: [],
    sex: slot % 2 === 0 ? 'F' : 'M',
    is_living: living,
    lineage_group: 'ancestor',
    branch: 'alder_main',
    birth_edtf: `${birthYear}-04-10`,
    death_edtf: living ? '' : `${Math.min(birthYear + 62, 1988)}`,
    portrait_url: null,
  };
}

function makePlace(slot: number): Place {
  return {
    id: `plc_diff_${slot}`,
    slug: `diff-place-${slot}`,
    name: `Cedarville${slot}`,
    full_name: `Cedarville${slot}, Ohio, USA`,
    place_type: 'town',
    parent_id: null,
    lat: 40.1 + slot * 0.1,
    lng: -83.1 - slot * 0.1,
  };
}

function makeSource(slot: number): SourceRecord {
  return {
    id: `src_diff_${slot}`,
    citation: `Cedar County Register Vol ${slot}`,
    source_type: 'vital_record',
  };
}

function makeEvent(slot: number, year: number, placeId: string | null, sourceId: string | null): RawEvent {
  return {
    id: `evt_diff_${slot}`,
    title: `Census Record ${slot} (${year})`,
    scope: 'family',
    event_kind: 'residence_anchor',
    edtf_date: `${year}-06-01`,
    place_id: placeId,
    summary: `Recorded in Cedarville in ${year}.`,
    participants: [{ person_id: 'per_diff_1', role: 'head' }],
    sources: sourceId ? [{ source_id: sourceId, confidence: 'high' }] : [],
  };
}

describe('Differential: InMemoryArchiveRepository vs Cloudflare D1 + R2 (Miniflare)', () => {
  it('maintains identical snapshot, revision history, conflict rollbacks, reverts, and compiled bundles across seeded operation sequences', async () => {
    const mf = createMiniflareWorker({
      d1Databases: { DB: 'kinloom-diff-db' },
      r2Buckets: { MEDIA_BUCKET: 'kinloom-diff-bucket' },
    });

    try {
      const db = (await mf.getD1Database('DB')) as unknown as D1Database;
      const bucket = (await mf.getR2Bucket('MEDIA_BUCKET')) as unknown as R2Bucket;
      await applySqlScript(db, INITIAL_MIGRATION_SQL);
      await applySqlScript(db, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(db, REVISION_BATCHES_MIGRATION_SQL);

      const siteConfig = createSyntheticSiteConfig();

      const sequences = await fc.sample(fc.array(opSpecArb, { minLength: 6, maxLength: 8 }), {
        seed: REPO_DIFF_SEED,
        numRuns: 4,
      });

      let runCounter = 0;
      for (const ops of sequences) {
        runCounter += 1;
        await db.batch([
          db.prepare('DELETE FROM revision_batches'),
          db.prepare('DELETE FROM steward_reviews'),
          db.prepare('DELETE FROM revisions'),
          db.prepare('DELETE FROM entities'),
          db.prepare('DELETE FROM kinship_edges'),
          db.prepare('DELETE FROM sqlite_sequence'),
        ]);

        const memPorts = createInMemoryServerPorts(siteConfig);
        const clock = memPorts.clock;
        const d1Repo = createD1ArchiveRepository(db);
        const r2Cache = new R2IncrementalPatchBundleCache({
          bucket,
          siteConfig,
          clock,
          key: `diff-run-${runCounter}/archive-bundle.json`,
        });

        const memWriter = new WikiWriteService({
          repository: memPorts.repository,
          bundleCache: memPorts.bundleCache,
          clock,
          siteConfig,
        });
        const d1Writer = new WikiWriteService({
          repository: d1Repo,
          bundleCache: r2Cache,
          clock,
          siteConfig,
        });

        const memReader = new BundleReadService({
          repository: memPorts.repository,
          bundleCache: memPorts.bundleCache,
          siteConfig,
          clock,
        });
        const d1Reader = new BundleReadService({
          repository: d1Repo,
          bundleCache: r2Cache,
          siteConfig,
          clock,
        });

        const author = {
          author_id: 'usr_diff',
          author_name: 'Differential Tester',
          author_type: 'human' as const,
        };

        const seedPerson = makePerson(1, 1860, false, 'Baseline');
        const seedSubmission: BatchSubmission = {
          batch_id: `seed_${runCounter}`,
          author_type: 'human',
          summary: 'addition: Seed baseline person',
          has_primary_source: true,
          patches: [
            {
              action: 'create',
              entity_type: 'person',
              entity_id: seedPerson.id,
              data: seedPerson as unknown as EntityPayload,
              summary: 'Create baseline person',
            },
          ],
        };
        await memWriter.submitBatch({ submission: seedSubmission, author });
        await d1Writer.submitBatch({ submission: seedSubmission, author });

        // Warm both bundle caches
        await memReader.getBundle({ ifNoneMatch: null });
        await d1Reader.getBundle({ ifNoneMatch: null });

        const committedBatchIds: string[] = [];

        for (const [stepIdx, op] of ops.entries()) {
          const batchId = `run${runCounter}_step${stepIdx}`;
          const revLabel = `R${stepIdx}`;

          if (op.kind === 'upsert_person') {
            const personId = `per_diff_${op.slot}`;
            const curMem = await memPorts.repository.getEntity('person', personId);
            const curD1 = await d1Repo.getEntity('person', personId);
            expect(curD1?.current_revision_id ?? null).toBe(curMem?.current_revision_id ?? null);

            const payload = makePerson(op.slot, op.birthYear, op.isLiving, revLabel);
            const submission: BatchSubmission = {
              batch_id: batchId,
              author_type: 'human',
              summary: `addition: Upsert ${personId}`,
              has_primary_source: true,
              patches: [
                curMem && !curMem.deleted_at
                  ? {
                      action: 'update',
                      entity_type: 'person',
                      entity_id: personId,
                      parent_revision_id: Number(curMem.current_revision_id),
                      data: payload as unknown as EntityPayload,
                      merge: false,
                      summary: `Update ${personId}`,
                    }
                  : {
                      action: 'create',
                      entity_type: 'person',
                      entity_id: personId,
                      data: payload as unknown as EntityPayload,
                      summary: `Create ${personId}`,
                    },
              ],
            };
            const rMem = await memWriter.submitBatch({ submission, author });
            const rD1 = await d1Writer.submitBatch({ submission, author });
            expect(rD1.revisions.length).toBe(rMem.revisions.length);
            committedBatchIds.push(batchId);
          } else if (op.kind === 'upsert_place') {
            const placeId = `plc_diff_${op.slot}`;
            const curMem = await memPorts.repository.getEntity('place', placeId);
            const payload = makePlace(op.slot);
            const submission: BatchSubmission = {
              batch_id: batchId,
              author_type: 'human',
              summary: `addition: Upsert ${placeId}`,
              has_primary_source: true,
              patches: [
                curMem && !curMem.deleted_at
                  ? {
                      action: 'update',
                      entity_type: 'place',
                      entity_id: placeId,
                      parent_revision_id: Number(curMem.current_revision_id),
                      data: payload as unknown as EntityPayload,
                      merge: false,
                      summary: `Update ${placeId}`,
                    }
                  : {
                      action: 'create',
                      entity_type: 'place',
                      entity_id: placeId,
                      data: payload as unknown as EntityPayload,
                      summary: `Create ${placeId}`,
                    },
              ],
            };
            await memWriter.submitBatch({ submission, author });
            await d1Writer.submitBatch({ submission, author });
            committedBatchIds.push(batchId);
          } else if (op.kind === 'upsert_source') {
            const sourceId = `src_diff_${op.slot}`;
            const curMem = await memPorts.repository.getEntity('source', sourceId);
            const payload = makeSource(op.slot);
            const submission: BatchSubmission = {
              batch_id: batchId,
              author_type: 'human',
              summary: `research: Upsert ${sourceId}`,
              has_primary_source: true,
              patches: [
                curMem && !curMem.deleted_at
                  ? {
                      action: 'update',
                      entity_type: 'source',
                      entity_id: sourceId,
                      parent_revision_id: Number(curMem.current_revision_id),
                      data: payload as unknown as EntityPayload,
                      merge: false,
                      summary: `Update ${sourceId}`,
                    }
                  : {
                      action: 'create',
                      entity_type: 'source',
                      entity_id: sourceId,
                      data: payload as unknown as EntityPayload,
                      summary: `Create ${sourceId}`,
                    },
              ],
            };
            await memWriter.submitBatch({ submission, author });
            await d1Writer.submitBatch({ submission, author });
            committedBatchIds.push(batchId);
          } else if (op.kind === 'upsert_event') {
            const eventId = `evt_diff_${op.slot}`;
            const curMem = await memPorts.repository.getEntity('event', eventId);
            const placeRow = await memPorts.repository.getEntity('place', 'plc_diff_1');
            const sourceRow = await memPorts.repository.getEntity('source', 'src_diff_1');
            const payload = makeEvent(
              op.slot,
              op.year,
              placeRow && !placeRow.deleted_at ? 'plc_diff_1' : null,
              sourceRow && !sourceRow.deleted_at ? 'src_diff_1' : null
            );
            const submission: BatchSubmission = {
              batch_id: batchId,
              author_type: 'human',
              summary: `addition: Upsert ${eventId}`,
              has_primary_source: true,
              patches: [
                curMem && !curMem.deleted_at
                  ? {
                      action: 'update',
                      entity_type: 'event',
                      entity_id: eventId,
                      parent_revision_id: Number(curMem.current_revision_id),
                      data: payload as unknown as EntityPayload,
                      merge: false,
                      summary: `Update ${eventId}`,
                    }
                  : {
                      action: 'create',
                      entity_type: 'event',
                      entity_id: eventId,
                      data: payload as unknown as EntityPayload,
                      summary: `Create ${eventId}`,
                    },
              ],
            };
            await memWriter.submitBatch({ submission, author });
            await d1Writer.submitBatch({ submission, author });
            committedBatchIds.push(batchId);
          } else if (op.kind === 'delete_and_restore_person') {
            const personId = `per_diff_${op.slot}`;
            const curMem = await memPorts.repository.getEntity('person', personId);
            if (curMem && !curMem.deleted_at && personId !== 'per_diff_1') {
              const delSub: BatchSubmission = {
                batch_id: `${batchId}_del`,
                author_type: 'human',
                summary: `chore: Delete ${personId}`,
                has_primary_source: true,
                patches: [
                  {
                    action: 'delete',
                    entity_type: 'person',
                    entity_id: personId,
                    parent_revision_id: Number(curMem.current_revision_id),
                    summary: `Soft delete ${personId}`,
                  },
                ],
              };
              const dMem = await memWriter.submitBatch({ submission: delSub, author });
              const dD1 = await d1Writer.submitBatch({ submission: delSub, author });
              expect(dD1.revisions.length).toBe(dMem.revisions.length);

              const restoreSub: BatchSubmission = {
                batch_id: `${batchId}_res`,
                author_type: 'human',
                summary: `fix: Restore ${personId}`,
                has_primary_source: true,
                patches: [
                  {
                    action: 'restore',
                    entity_type: 'person',
                    entity_id: personId,
                    parent_revision_id: Number(dMem.revisions[0]!.revision_id),
                    data: 'data' in curMem ? curMem.data : undefined,
                    summary: `Restore ${personId}`,
                  },
                ],
              };
              await memWriter.submitBatch({ submission: restoreSub, author });
              await d1Writer.submitBatch({ submission: restoreSub, author });
            }
          } else if (op.kind === 'conflict_update_person') {
            const personId = `per_diff_${op.slot}`;
            const curMem = await memPorts.repository.getEntity('person', personId);
            if (curMem && !curMem.deleted_at && Number(curMem.current_revision_id) > 1) {
              const staleParent = Number(curMem.current_revision_id) - 1;
              const badSub: BatchSubmission = {
                batch_id: `${batchId}_conflict`,
                author_type: 'human',
                summary: 'fix: Stale parent conflict check',
                has_primary_source: true,
                patches: [
                  {
                    action: 'update',
                    entity_type: 'person',
                    entity_id: personId,
                    parent_revision_id: staleParent,
                    data: makePerson(op.slot, 1870, false, 'Conflict') as unknown as EntityPayload,
                    merge: false,
                    summary: 'Should conflict',
                  },
                ],
              };
              await expect(memWriter.submitBatch({ submission: badSub, author })).rejects.toThrow();
              await expect(d1Writer.submitBatch({ submission: badSub, author })).rejects.toThrow();
            }
          } else if (op.kind === 'revert_last_batch') {
            const lastId = committedBatchIds.pop();
            if (lastId) {
              let memOk = true;
              let d1Ok = true;
              try {
                await memWriter.revertBatch({
                  batchId: asBatchId(lastId),
                  summary: 'Differential revert',
                  author,
                });
              } catch {
                memOk = false;
              }
              try {
                await d1Writer.revertBatch({
                  batchId: asBatchId(lastId),
                  summary: 'Differential revert',
                  author,
                });
              } catch {
                d1Ok = false;
              }
              expect(d1Ok).toBe(memOk);
            }
          }
        }

        // Compare full active snapshots, revision counts, and compiled bundles from both backends
        const memSnap = await memPorts.repository.loadActiveSnapshot();
        const d1Snap = await d1Repo.loadActiveSnapshot();
        expect(d1Snap.head_revision_id).toBe(memSnap.head_revision_id);
        expect(d1Snap.entities.length).toBe(memSnap.entities.length);
        expect(d1Snap.kinship.length).toBe(memSnap.kinship.length);

        // Compare grouped getActiveEntityCounts parity between D1, InMemory, and full snapshot tallies
        const memCounts = await memPorts.repository.getActiveEntityCounts?.();
        const d1Counts = await d1Repo.getActiveEntityCounts?.();
        expect(memCounts).toBeDefined();
        expect(d1Counts).toBeDefined();
        expect(d1Counts).toEqual(memCounts);
        expect(d1Counts?.head_revision_id).toBe(d1Snap.head_revision_id);
        expect(
          (d1Counts?.person ?? 0) +
            (d1Counts?.event ?? 0) +
            (d1Counts?.place ?? 0) +
            (d1Counts?.source ?? 0) +
            (d1Counts?.media ?? 0) +
            (d1Counts?.narrative ?? 0)
        ).toBe(d1Snap.entities.length);

        // Compare targeted loadActiveEntitiesByTypes parity across subsets, duplicates, and empty lists
        for (const subset of [
          ['person', 'narrative'] as const,
          ['person', 'event'] as const,
          ['person', 'place', 'event', 'narrative'] as const,
          ['person', 'person'] as const,
          [] as const,
        ]) {
          const memSlice = await memPorts.repository.loadActiveEntitiesByTypes?.(subset);
          const d1Slice = await d1Repo.loadActiveEntitiesByTypes?.(subset);
          expect(memSlice).toBeDefined();
          expect(d1Slice).toBeDefined();
          expect(d1Slice?.head_revision_id).toBe(memSlice?.head_revision_id);
          expect(d1Slice?.entities).toEqual(memSlice?.entities);
        }

        // Compare targeted loadActiveKinshipEdges parity between InMemory and D1
        const memEdges = await memPorts.repository.loadActiveKinshipEdges?.();
        const d1Edges = await d1Repo.loadActiveKinshipEdges?.();
        expect(memEdges).toBeDefined();
        expect(d1Edges).toBeDefined();
        expect(d1Edges?.head_revision_id).toBe(memEdges?.head_revision_id);
        expect(d1Edges?.edges).toEqual(memEdges?.edges);

        // Verify identical Steward Review Stamp resolution (batch inheritance + direct override) on both backends
        const seedBatchId = `seed_${runCounter}`;
        await memPorts.repository.upsertStewardReview({
          target_kind: 'batch',
          target_id: seedBatchId,
          reviewer_id: 'steward@example.test',
          reviewer_name: 'Archive Steward',
          note: 'Differential review stamp',
          reviewed_at: clock.nowIso(),
        });
        await d1Repo.upsertStewardReview({
          target_kind: 'batch',
          target_id: seedBatchId,
          reviewer_id: 'steward@example.test',
          reviewer_name: 'Archive Steward',
          note: 'Differential review stamp',
          reviewed_at: clock.nowIso(),
        });

        const memRevs = await memPorts.repository.listRevisions({ limit: 100 });
        const d1Revs = await d1Repo.listRevisions({ limit: 100 });
        expect(d1Revs.items.length).toBe(memRevs.items.length);
        expect(d1Revs.items.map((r) => r.review ?? null)).toEqual(memRevs.items.map((r) => r.review ?? null));

        const memRes = await memReader.getBundle({ ifNoneMatch: null });
        const d1Res = await d1Reader.getBundle({ ifNoneMatch: null });
        expect(memRes.status).toBe('hit');
        expect(d1Res.status).toBe('hit');
        if (memRes.status === 'hit' && d1Res.status === 'hit') {
          const memText =
            typeof memRes.object.body === 'string'
              ? memRes.object.body
              : new TextDecoder().decode(await readStreamToBytes(memRes.object.body));
          const d1Text =
            typeof d1Res.object.body === 'string'
              ? d1Res.object.body
              : new TextDecoder().decode(await readStreamToBytes(d1Res.object.body));
          expect(JSON.parse(d1Text)).toEqual(JSON.parse(memText));
        }
      }
    } finally {
      await mf.dispose();
    }
  }, 30_000);

  it('maintains 0011 revision_batches parity: duplicate batch_id, invalid change_kind, revert, listRevisionBatchesByIds, digest-metadata cascade, standalone override, and legacy fallback', async () => {
    const mf = createMiniflareWorker({
      d1Databases: {
        DB_0011: 'kinloom-diff-0011-db',
        DB_LEGACY: 'kinloom-diff-legacy-db',
      },
    });

    try {
      const db = (await mf.getD1Database('DB_0011')) as unknown as D1Database;
      await applySqlScript(db, INITIAL_MIGRATION_SQL);
      await applySqlScript(db, STEWARD_REVIEWS_MIGRATION_SQL);
      await applySqlScript(db, REVISION_BATCHES_MIGRATION_SQL);

      const siteConfig = createSyntheticSiteConfig();
      const memPorts = createInMemoryServerPorts(siteConfig);
      const memRepo = memPorts.repository;
      const d1Repo = createD1ArchiveRepository(db);

      const author = {
        author_id: 'usr_diff',
        author_name: 'Differential Tester',
        author_type: 'human' as const,
      };
      const t1 = '2026-06-01T10:00:00.000Z';
      const t2 = '2026-06-02T10:00:00.000Z';
      const t3 = '2026-06-03T10:00:00.000Z';
      const t4 = '2026-06-04T10:00:00.000Z';

      const person1 = makePerson(1, 1860, false, 'Alder');
      const person2 = makePerson(2, 1864, false, 'Birch');
      const place1 = makePlace(1);

      // 1. Grouped chunked batches (batch_group_id) with revision_count = operations.length
      const chunk1Params = {
        batch_id: asBatchId('batch_grp_1'),
        author,
        nowIso: t1,
        batchMetadata: {
          batch_group_id: 'grp_sync_1',
          change_kind: 'addition' as const,
          title: 'Added Alder and Birch founders',
          notes: 'Part 1 of 2',
          include_in_digest: true,
        },
        operations: [
          {
            entity_type: 'person' as const,
            entity_id: person1.id,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'addition: Added Alder and Birch founders',
            has_primary_source: true,
            before_json: null,
            after_json: person1 as unknown as EntityPayload,
          },
          {
            entity_type: 'person' as const,
            entity_id: person2.id,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'addition: Added Alder and Birch founders',
            has_primary_source: true,
            before_json: null,
            after_json: person2 as unknown as EntityPayload,
          },
        ],
      };

      const memC1 = await memRepo.commitAtomicMutations(chunk1Params);
      const d1C1 = await d1Repo.commitAtomicMutations(chunk1Params);
      expect(memC1.kind).toBe('committed');
      expect(d1C1.kind).toBe('committed');
      if (memC1.kind === 'committed' && d1C1.kind === 'committed') {
        expect(d1C1.revisions).toEqual(memC1.revisions);
        expect(d1C1.revisions[0]?.change_kind).toBe('addition');
        expect(d1C1.revisions[0]?.include_in_digest).toBe(true);
      }

      const chunk2Params = {
        batch_id: asBatchId('batch_grp_2'),
        author,
        nowIso: t2,
        batchMetadata: {
          batch_group_id: 'grp_sync_1',
          change_kind: 'addition' as const,
          title: 'Added Alder and Birch founders',
          notes: 'Part 2 of 2',
          include_in_digest: true,
        },
        operations: [
          {
            entity_type: 'place' as const,
            entity_id: place1.id,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'addition: Added Alder and Birch founders',
            has_primary_source: true,
            before_json: null,
            after_json: place1 as unknown as EntityPayload,
          },
        ],
      };
      await memRepo.commitAtomicMutations(chunk2Params);
      await d1Repo.commitAtomicMutations(chunk2Params);

      // 2. Duplicate batch_id -> 409 DUPLICATE_BATCH_ID (never optimistic-lock conflict)
      const dupParams = {
        batch_id: asBatchId('batch_grp_1'),
        author,
        nowIso: t2,
        batchMetadata: {
          change_kind: 'research' as const,
          title: 'Duplicate batch id attempt',
          include_in_digest: true,
        },
        operations: [
          {
            entity_type: 'source' as const,
            entity_id: 'src_dup_1',
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'research: Duplicate batch id attempt',
            has_primary_source: true,
            before_json: null,
            after_json: makeSource(1) as unknown as EntityPayload,
          },
        ],
      };
      await expect(memRepo.commitAtomicMutations(dupParams)).rejects.toMatchObject({
        status: 409,
        code: 'DUPLICATE_BATCH_ID',
      });
      await expect(d1Repo.commitAtomicMutations(dupParams)).rejects.toMatchObject({
        status: 409,
        code: 'DUPLICATE_BATCH_ID',
      });

      // 3. Invalid change_kind -> 400 VALIDATION_ERROR (never optimistic-lock conflict)
      const invalidKindParams = {
        batch_id: asBatchId('batch_bad_kind'),
        author,
        nowIso: t2,
        batchMetadata: {
          change_kind: 'bogus_kind' as unknown as ChangeKind,
          title: 'Invalid kind test',
          include_in_digest: true,
        },
        operations: [
          {
            entity_type: 'source' as const,
            entity_id: 'src_bad_1',
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Invalid kind test',
            has_primary_source: true,
            before_json: null,
            after_json: makeSource(2) as unknown as EntityPayload,
          },
        ],
      };
      await expect(memRepo.commitAtomicMutations(invalidKindParams)).rejects.toMatchObject({
        status: 400,
        code: 'VALIDATION_ERROR',
      });
      await expect(d1Repo.commitAtomicMutations(invalidKindParams)).rejects.toMatchObject({
        status: 400,
        code: 'VALIDATION_ERROR',
      });

      // 4. Standalone revision (batch_id = null) with explicit change_kind/include_in_digest
      const standaloneParams = {
        batch_id: null,
        author,
        nowIso: t3,
        operations: [
          {
            entity_type: 'person' as const,
            entity_id: person1.id,
            action: 'update' as const,
            expected_parent_revision_id: asRevisionId(1),
            summary: 'Corrected birth date for Alder1',
            has_primary_source: true,
            change_kind: 'fix' as const,
            include_in_digest: true,
            before_json: person1 as unknown as EntityPayload,
            after_json: { ...person1, birth_edtf: '1860-04-11' } as unknown as EntityPayload,
          },
        ],
      };
      const memStandalone = await memRepo.commitAtomicMutations(standaloneParams);
      const d1Standalone = await d1Repo.commitAtomicMutations(standaloneParams);
      expect(memStandalone.kind).toBe('committed');
      expect(d1Standalone.kind).toBe('committed');
      const standaloneRevId =
        d1Standalone.kind === 'committed'
          ? asRevisionId(d1Standalone.revisions[0]!.revision_id)
          : asRevisionId(0);

      // 5. listRevisionBatchesByIds parity
      const memBatches = await memRepo.listRevisionBatchesByIds!(['batch_grp_1', 'batch_grp_2', 'missing']);
      const d1Batches = await d1Repo.listRevisionBatchesByIds!(['batch_grp_1', 'batch_grp_2', 'missing']);
      expect(Object.fromEntries(d1Batches)).toEqual(Object.fromEntries(memBatches));
      expect(d1Batches.get('batch_grp_1')?.revision_count).toBe(2);
      expect(d1Batches.get('batch_grp_2')?.revision_count).toBe(1);

      // 6. updateRevisionBatchDigestMetadata cascades across sibling batch_group_id rows
      const memUpdated = await memRepo.updateRevisionBatchDigestMetadata!(
        asBatchId('batch_grp_1'),
        { change_kind: 'research', title: 'Updated grouped title', include_in_digest: false },
        'admin@example.test',
        t4
      );
      const d1Updated = await d1Repo.updateRevisionBatchDigestMetadata!(
        asBatchId('batch_grp_1'),
        { change_kind: 'research', title: 'Updated grouped title', include_in_digest: false },
        'admin@example.test',
        t4
      );
      expect(d1Updated).toEqual(memUpdated);

      const memAfterCascade = await memRepo.listRevisionBatchesByIds!(['batch_grp_1', 'batch_grp_2']);
      const d1AfterCascade = await d1Repo.listRevisionBatchesByIds!(['batch_grp_1', 'batch_grp_2']);
      expect(Object.fromEntries(d1AfterCascade)).toEqual(Object.fromEntries(memAfterCascade));
      expect(d1AfterCascade.get('batch_grp_2')?.title).toBe('Updated grouped title');
      expect(d1AfterCascade.get('batch_grp_2')?.change_kind).toBe('research');
      expect(d1AfterCascade.get('batch_grp_2')?.include_in_digest).toBe(false);
      expect(d1AfterCascade.get('batch_grp_2')?.updated_by).toBe('admin@example.test');

      // 7. upsertStandaloneRevisionDigestOverride writes companion rev_<id> row without mutating revisions
      const memOverride = await memRepo.upsertStandaloneRevisionDigestOverride!(
        standaloneRevId,
        { change_kind: 'chore', include_in_digest: false },
        'admin@example.test',
        t4
      );
      const d1Override = await d1Repo.upsertStandaloneRevisionDigestOverride!(
        standaloneRevId,
        { change_kind: 'chore', include_in_digest: false },
        'admin@example.test',
        t4
      );
      expect(d1Override).toEqual(memOverride);
      expect(d1Override?.batch_id).toBe(`rev_${standaloneRevId}`);
      // Original revisions row remains strictly append-only (still 'fix' / true)
      const d1RevAfterOverride = await d1Repo.getRevisionById(standaloneRevId);
      const memRevAfterOverride = await memRepo.getRevisionById(standaloneRevId);
      expect(d1RevAfterOverride?.change_kind).toBe('fix');
      expect(memRevAfterOverride?.change_kind).toBe('fix');

      // 8. markBatchReverted parity (including no-op on unknown/pre-0011 batch)
      await memRepo.markBatchReverted!(asBatchId('batch_grp_1'), t4);
      await d1Repo.markBatchReverted!(asBatchId('batch_grp_1'), t4);
      await memRepo.markBatchReverted!(asBatchId('pre_0011_batch'), t4);
      await d1Repo.markBatchReverted!(asBatchId('pre_0011_batch'), t4);
      const memAfterRevert = await memRepo.listRevisionBatchesByIds!(['batch_grp_1']);
      const d1AfterRevert = await d1Repo.listRevisionBatchesByIds!(['batch_grp_1']);
      expect(d1AfterRevert.get('batch_grp_1')?.reverted_at).toBe(t4);
      expect(d1AfterRevert.get('batch_grp_1')).toEqual(memAfterRevert.get('batch_grp_1'));

      // 9. listRevisions filters: change_kind, from, to
      const memFix = await memRepo.listRevisions({ change_kind: 'fix' });
      const d1Fix = await d1Repo.listRevisions({ change_kind: 'fix' });
      expect(d1Fix.items.map((r) => r.revision_id)).toEqual(memFix.items.map((r) => r.revision_id));
      expect(d1Fix.items).toHaveLength(1);

      const memWindow = await memRepo.listRevisions({ from: t2, to: t3 });
      const d1Window = await d1Repo.listRevisions({ from: t2, to: t3 });
      expect(d1Window.items.map((r) => r.revision_id)).toEqual(memWindow.items.map((r) => r.revision_id));
      expect(d1Window.items).toHaveLength(2);

      // 10. Pre-0011 legacy D1 schema fallback (reads + writes succeed without 500s)
      const legacyDb = (await mf.getD1Database('DB_LEGACY')) as unknown as D1Database;
      await applySqlScript(legacyDb, INITIAL_MIGRATION_SQL);
      await applySqlScript(legacyDb, STEWARD_REVIEWS_MIGRATION_SQL);
      const legacyRepo = createD1ArchiveRepository(legacyDb);

      const legacyCommit = await legacyRepo.commitAtomicMutations(chunk1Params);
      expect(legacyCommit.kind).toBe('committed');
      const legacyList = await legacyRepo.listRevisions({ limit: 10 });
      expect(legacyList.items).toHaveLength(2);
      expect((await legacyRepo.listRevisionBatchesByIds!(['batch_grp_1'])).size).toBe(0);
      expect(await legacyRepo.listRevisions({ change_kind: 'addition' })).toEqual({
        items: [],
        next_cursor: null,
      });
      expect(
        await legacyRepo.updateRevisionBatchDigestMetadata!(
          asBatchId('batch_grp_1'),
          { title: 'No-op' },
          'admin@example.test',
          t4
        )
      ).toBeNull();
      expect(
        await legacyRepo.upsertStandaloneRevisionDigestOverride!(
          asRevisionId(1),
          { include_in_digest: false },
          'admin@example.test',
          t4
        )
      ).toBeNull();
      await expect(legacyRepo.markBatchReverted!(asBatchId('batch_grp_1'), t4)).resolves.toBeUndefined();

      // Suppress unused import check if KinloomHttpError is only referenced structurally
      expect(KinloomHttpError).toBeDefined();
    } finally {
      await mf.dispose();
    }
  }, 30_000);

  it('keeps getActiveEntityCounts identical across empty D1 tables, active entities, and soft-deleted rows', async () => {
    const mf = createMiniflareWorker({
      d1Databases: {
        DB_COUNTS: 'kinloom-diff-counts-db',
      },
    });

    try {
      const db = (await mf.getD1Database('DB_COUNTS')) as unknown as D1Database;
      await applySqlScript(db, INITIAL_MIGRATION_SQL);

      const siteConfig = createSyntheticSiteConfig();
      const memRepo = createInMemoryServerPorts(siteConfig).repository;
      const d1Repo = createD1ArchiveRepository(db);

      const emptyExpected = {
        head_revision_id: asRevisionId(0),
        person: 0,
        event: 0,
        place: 0,
        source: 0,
        media: 0,
        narrative: 0,
      };
      expect(await memRepo.getActiveEntityCounts?.()).toEqual(emptyExpected);
      expect(await d1Repo.getActiveEntityCounts?.()).toEqual(emptyExpected);

      const author = {
        author_id: 'usr_counts',
        author_name: 'Counts Verifier',
        author_type: 'human' as const,
      };
      const person1 = makePerson(1, 1880, false, 'Alder');
      const person2 = makePerson(2, 1998, true, 'Birch');
      const place1 = makePlace(1);

      const createParams = {
        batch_id: null,
        author,
        nowIso: '2026-06-10T12:00:00.000Z',
        operations: [
          {
            entity_type: 'person' as const,
            entity_id: person1.id,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Create deceased person',
            has_primary_source: true,
            before_json: null,
            after_json: person1,
          },
          {
            entity_type: 'person' as const,
            entity_id: person2.id,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Create living person',
            has_primary_source: false,
            before_json: null,
            after_json: person2,
          },
          {
            entity_type: 'place' as const,
            entity_id: place1.id,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Create place',
            has_primary_source: true,
            before_json: null,
            after_json: place1,
          },
        ],
      };
      expect((await memRepo.commitAtomicMutations(createParams)).kind).toBe('committed');
      expect((await d1Repo.commitAtomicMutations(createParams)).kind).toBe('committed');

      const populatedExpected = {
        head_revision_id: asRevisionId(3),
        person: 2,
        event: 0,
        place: 1,
        source: 0,
        media: 0,
        narrative: 0,
      };
      expect(await memRepo.getActiveEntityCounts?.()).toEqual(populatedExpected);
      expect(await d1Repo.getActiveEntityCounts?.()).toEqual(populatedExpected);

      const deleteParams = {
        batch_id: null,
        author,
        nowIso: '2026-06-10T12:05:00.000Z',
        operations: [
          {
            entity_type: 'person' as const,
            entity_id: person2.id,
            action: 'delete' as const,
            expected_parent_revision_id: asRevisionId(2),
            summary: 'Soft-delete living person',
            has_primary_source: false,
            before_json: person2,
            after_json: null,
          },
          {
            entity_type: 'place' as const,
            entity_id: place1.id,
            action: 'delete' as const,
            expected_parent_revision_id: asRevisionId(3),
            summary: 'Soft-delete place',
            has_primary_source: true,
            before_json: place1,
            after_json: null,
          },
        ],
      };
      expect((await memRepo.commitAtomicMutations(deleteParams)).kind).toBe('committed');
      expect((await d1Repo.commitAtomicMutations(deleteParams)).kind).toBe('committed');

      const afterDeleteExpected = {
        head_revision_id: asRevisionId(5),
        person: 1,
        event: 0,
        place: 0,
        source: 0,
        media: 0,
        narrative: 0,
      };
      const d1AfterDelete = await d1Repo.getActiveEntityCounts?.();
      const memAfterDelete = await memRepo.getActiveEntityCounts?.();
      expect(memAfterDelete).toEqual(afterDeleteExpected);
      expect(d1AfterDelete).toEqual(afterDeleteExpected);

      const d1Snap = await d1Repo.loadActiveSnapshot();
      expect(d1Snap.entities).toHaveLength(1);
      expect(d1Snap.entities[0]?.entity_id).toBe(person1.id);
    } finally {
      await mf.dispose();
    }
  }, 30_000);

  it('commits multi-chunk mixed UTF-8 creates with identical D1/InMemory parity, rolls back duplicate create conflicts atomically, and uses idx_revisions_entity_history', async () => {
    const mf = createMiniflareWorker({
      d1Databases: {
        DB_MULTI_CREATE: 'kinloom-diff-multi-create-db',
      },
    });

    try {
      const db = (await mf.getD1Database('DB_MULTI_CREATE')) as unknown as D1Database;
      await applySqlScript(db, INITIAL_MIGRATION_SQL);

      const siteConfig = createSyntheticSiteConfig();
      const memRepo = createInMemoryServerPorts(siteConfig).repository;
      const d1Repo = createD1ArchiveRepository(db);

      // Verify EXPLAIN QUERY PLAN uses json_each as outer loop and probes idx_revisions_entity_history
      const planRes = await db
        .prepare(
          `EXPLAIN QUERY PLAN
           INSERT INTO entities (
             entity_type, entity_id, slug, data_json, current_revision_id,
             has_primary_source, deleted_at, updated_at
           )
           SELECT j.entity_type, j.entity_id, j.slug, r.after_json, r.revision_id,
                  r.has_primary_source, j.deleted_at, ?
           FROM (
             SELECT json_extract(value, '$[0]') AS entity_type,
                    json_extract(value, '$[1]') AS entity_id,
                    json_extract(value, '$[2]') AS slug,
                    json_extract(value, '$[3]') AS deleted_at
             FROM json_each(?)
           ) AS j
           CROSS JOIN revisions AS r
             ON r.entity_type = j.entity_type
            AND r.entity_id = j.entity_id
          WHERE r.revision_id BETWEEN (SELECT MAX(revision_id) FROM revisions) - ?
                                  AND (SELECT MAX(revision_id) FROM revisions)`
        )
        .bind('2026-06-12T12:00:00.000Z', '[]', 0)
        .all<{ detail?: string }>();
      const planText = planRes.results.map((r) => String(r.detail ?? '')).join('\n');
      expect(planText).toMatch(/SCAN json_each/i);
      expect(planText).toMatch(/SEARCH r USING INDEX idx_revisions_entity_history/i);

      const author = {
        author_id: 'usr_utf8',
        author_name: 'Åsa Lindström',
        author_type: 'agent' as const,
      };
      const utf8Pad = 'Åsa Lindström • Łukasz Świątek-Żółć • 家族🌳 '.repeat(6_000);
      const p1 = {
        ...makePerson(101, 1875, false, 'Lindström'),
        full_name: 'Åsa Lindström',
        given_name: 'Åsa',
        notes: utf8Pad,
      };
      const p2 = {
        ...makePerson(102, 1899, false, 'Świątek-Żółć'),
        full_name: 'Łukasz Świątek-Żółć',
        given_name: 'Łukasz',
        notes: utf8Pad,
      };
      const p3 = {
        ...makePerson(103, 1922, false, 'van der Meer'),
        full_name: 'Willem van der Meer',
        given_name: 'Willem',
        notes: utf8Pad,
      };
      const p4Deleted = {
        ...makePerson(104, 1850, false, 'Klooster'),
        full_name: 'Hendrik Klooster',
        given_name: 'Hendrik',
        notes: utf8Pad,
      };

      const multiChunkParams = {
        batch_id: null,
        author,
        nowIso: '2026-06-12T12:00:00.000Z',
        operations: [
          {
            entity_type: 'person' as const,
            entity_id: p1.id,
            slug: p1.slug,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Multi-chunk UTF-8 seed',
            has_primary_source: true,
            before_json: null,
            after_json: p1,
          },
          {
            entity_type: 'kinship_edge' as const,
            entity_id: 'edge_utf8_1',
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Multi-chunk UTF-8 seed',
            has_primary_source: true,
            before_json: null,
            after_json: { from: p1.id, to: p2.id, relation: 'parent', family_xref: '@F101@' },
          },
          {
            entity_type: 'person' as const,
            entity_id: p2.id,
            slug: p2.slug,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Multi-chunk UTF-8 seed',
            has_primary_source: true,
            before_json: null,
            after_json: p2,
          },
          {
            entity_type: 'person' as const,
            entity_id: p3.id,
            slug: p3.slug,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Multi-chunk UTF-8 seed',
            has_primary_source: true,
            before_json: null,
            after_json: p3,
          },
          {
            entity_type: 'kinship_edge' as const,
            entity_id: 'edge_utf8_2',
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Multi-chunk UTF-8 seed',
            has_primary_source: true,
            before_json: null,
            after_json: { from: p2.id, to: p3.id, relation: 'parent', family_xref: '@F102@' },
          },
          {
            entity_type: 'person' as const,
            entity_id: p4Deleted.id,
            slug: p4Deleted.slug,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Multi-chunk UTF-8 seed',
            has_primary_source: true,
            soft_delete: true,
            before_json: null,
            after_json: p4Deleted,
          },
        ],
      };

      const memRes = await memRepo.commitAtomicMutations(multiChunkParams);
      const d1Res = await d1Repo.commitAtomicMutations(multiChunkParams);
      expect(memRes).toEqual(d1Res);
      expect(d1Res.kind).toBe('committed');
      if (d1Res.kind === 'committed') {
        expect(d1Res.head_revision_id).toBe(asRevisionId(6));
        expect(d1Res.revisions.map((r) => r.revision_id)).toEqual([1, 2, 3, 4, 5, 6]);
      }

      const memSnap = await memRepo.loadActiveSnapshot();
      const d1Snap = await d1Repo.loadActiveSnapshot();
      expect(d1Snap).toEqual(memSnap);
      expect(d1Snap.entities.find((e) => e.entity_id === p1.id)?.data).toEqual(p1);
      expect(d1Snap.entities.find((e) => e.entity_id === p2.id)?.data).toEqual(p2);
      expect(d1Snap.entities.find((e) => e.entity_id === p3.id)?.data).toEqual(p3);
      expect(d1Snap.kinship.map((k) => [k.edge_id, k.current_revision_id])).toEqual([
        ['edge_utf8_1', 2],
        ['edge_utf8_2', 5],
      ]);

      // Duplicate entity_id in the same create batch must roll back atomically with zero partial inserts
      const pDupNew = makePerson(105, 1910, false, 'DupNew');
      const dupParams = {
        batch_id: null,
        author,
        nowIso: '2026-06-12T12:05:00.000Z',
        operations: [
          {
            entity_type: 'person' as const,
            entity_id: pDupNew.id,
            slug: pDupNew.slug,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Duplicate batch rollback check',
            has_primary_source: false,
            before_json: null,
            after_json: pDupNew,
          },
          {
            entity_type: 'person' as const,
            entity_id: pDupNew.id,
            slug: 'dup-new-2',
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: 'Duplicate batch rollback check',
            has_primary_source: false,
            before_json: null,
            after_json: { ...pDupNew, slug: 'dup-new-2' },
          },
        ],
      };
      const dupMemRes = await memRepo.commitAtomicMutations(dupParams);
      const dupD1Res = await d1Repo.commitAtomicMutations(dupParams);
      expect(dupMemRes.kind).toBe('conflict');
      expect(dupD1Res.kind).toBe('conflict');
      expect(await d1Repo.getHeadRevisionId()).toBe(asRevisionId(6));
      expect(await d1Repo.getEntity('person', pDupNew.id)).toBeNull();
    } finally {
      await mf.dispose();
    }
  }, 30_000);
});
