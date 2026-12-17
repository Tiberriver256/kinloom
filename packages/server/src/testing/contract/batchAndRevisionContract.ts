import {
  asBatchId,
  asRevisionId,
  deriveKinshipEdgeId,
  type EntityLookupKey,
  type EntitySlugLookupKey,
  entityLookupCompositeKey,
  entitySlugLookupCompositeKey,
  type RevisionRecord,
  toEntityPayload,
} from '@kinloom/core';
import { expect, it } from 'vitest';
import {
  CONTRACT_TEST_ORIGIN,
  createSyntheticEvent,
  createSyntheticHistoricalPerson,
  createSyntheticLivingPerson,
  seedAdminCookie,
  type WithContractHarness,
} from './harness.js';

export function registerBatchAndRevisionContractTests(withHarness: WithContractHarness): void {
  it('enforces optimistic 409 Conflict with zero partial writes on multi-op atomic rollback', async () => {
    await withHarness(async ({ ports, server }) => {
      const cookie = await seedAdminCookie(ports);
      const p1 = createSyntheticHistoricalPerson({ id: 'per_one', slug: 'person-one' });
      const p2 = createSyntheticHistoricalPerson({
        id: 'per_two',
        slug: 'person-two',
        full_name: 'Martha Alder',
        given_name: 'Martha',
      });

      await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            entity_id: p1.id,
            data: p1,
            summary: 'Create person one',
            has_primary_source: true,
          }),
        })
      );
      await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            entity_id: p2.id,
            data: p2,
            summary: 'Create person two',
            has_primary_source: true,
          }),
        })
      );

      await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person/${p2.id}`, {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            expected_parent_revision_id: 2,
            data: { ...p2, full_name: 'Martha Ellen Alder' },
            summary: 'Update Martha middle name',
            has_primary_source: true,
          }),
        })
      );

      const conflictResult = await ports.repository.commitAtomicMutations({
        batch_id: asBatchId('batch_rollback_test'),
        author: { author_id: 'admin@example.test', author_name: 'Admin', author_type: 'human' },
        nowIso: ports.clock.nowIso(),
        operations: [
          {
            entity_type: 'person',
            entity_id: p1.id,
            action: 'update',
            expected_parent_revision_id: asRevisionId(1),
            summary: 'Update p1 in doomed batch',
            has_primary_source: true,
            before_json: toEntityPayload(p1),
            after_json: toEntityPayload({ ...p1, full_name: 'Should Rollback' }),
          },
          {
            entity_type: 'person',
            entity_id: p2.id,
            action: 'update',
            expected_parent_revision_id: asRevisionId(2),
            summary: 'Stale p2 update triggers rollback',
            has_primary_source: true,
            before_json: toEntityPayload(p2),
            after_json: toEntityPayload({ ...p2, full_name: 'Stale Write' }),
          },
        ],
      });

      expect(conflictResult.kind).toBe('conflict');
      if (conflictResult.kind === 'conflict') {
        expect(conflictResult.entity_id).toBe(p2.id);
        expect(conflictResult.server_revision_id).toBe(3);
        expect(conflictResult.diff.hasChanges).toBe(true);
      }

      expect(await ports.repository.getHeadRevisionId()).toBe(3);
      const storedP1 = await ports.repository.getEntity('person', p1.id);
      expect(storedP1?.current_revision_id).toBe(1);
      expect(storedP1 && !('edge' in storedP1) ? storedP1.data['full_name'] : null).toBe('Arthur Alder');
    });
  });

  it('submits multi-step batches and unwinds batch revert strictly in reverse revision order', async () => {
    await withHarness(async ({ ports, server }) => {
      const cookie = await seedAdminCookie(ports);
      const person = createSyntheticHistoricalPerson({ id: 'per_batch_01', slug: 'batch-person' });

      const submitRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            batch_id: 'batch_census_1900',
            change_kind: 'research',
            title: 'Import 1900 census findings',
            summary: 'research: Import 1900 census findings',
            has_primary_source: true,
            patches: [
              {
                action: 'create',
                entity_type: 'person',
                entity_id: person.id,
                data: person,
                summary: 'Create Arthur from index',
              },
              {
                action: 'update',
                entity_type: 'person',
                entity_id: person.id,
                data: { full_name: 'Arthur J. Alder' },
                merge: true,
                summary: 'Add middle initial from sheet 4B',
              },
            ],
          }),
        })
      );
      expect(submitRes.status).toBe(201);
      const submitted = (await submitRes.json()) as {
        batch_id: string;
        revisions: RevisionRecord[];
        head_revision_id: number;
      };
      expect(submitted.revisions.map((r) => r.revision_id)).toEqual([1, 2]);
      expect(submitted.head_revision_id).toBe(2);

      // Unwind r2 then r1 so the person converges to soft-deleted rather than resurrected.
      const revertRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches/batch_census_1900/revert`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({ summary: 'Undo unverified census batch' }),
        })
      );
      expect(revertRes.status).toBe(201);
      const reverted = (await revertRes.json()) as {
        revisions: RevisionRecord[];
        head_revision_id: number;
      };
      expect(reverted.revisions.map((r) => r.reverted_revision_id)).toEqual([2, 1]);
      expect(reverted.head_revision_id).toBe(4);

      const rowAfterRevert = await ports.repository.getEntity('person', person.id);
      expect(rowAfterRevert?.deleted_at).not.toBeNull();
      expect(rowAfterRevert?.current_revision_id).toBe(4);
    });
  });

  it('batch-reads >100 entities across multiple types with missing IDs and avoids N+1 getEntity calls in submitBatch and revertBatch', async () => {
    await withHarness(async ({ ports, server }) => {
      const cookie = await seedAdminCookie(ports);
      const getEntitiesBatch = ports.repository.getEntitiesBatch?.bind(ports.repository);
      expect(typeof getEntitiesBatch).toBe('function');
      if (!getEntitiesBatch) {
        return;
      }
      const emptyMap = await getEntitiesBatch([]);
      expect(emptyMap.size).toBe(0);

      const patches: Array<Record<string, unknown>> = [];
      const lookupKeys: EntityLookupKey[] = [];

      for (let i = 0; i < 95; i += 1) {
        const id = `per_bulk_${String(i).padStart(3, '0')}`;
        const person = createSyntheticHistoricalPerson({
          id,
          slug: `bulk-person-${i}`,
          full_name: `Historical Person ${i}`,
        });
        patches.push({
          action: 'create',
          entity_type: 'person',
          entity_id: id,
          data: person,
          summary: `Create ${id}`,
        });
        lookupKeys.push({ entityType: 'person', entityId: id });
      }

      for (let i = 0; i < 20; i += 1) {
        const id = `evt_bulk_${String(i).padStart(2, '0')}`;
        const event = createSyntheticEvent({
          id,
          summary: `Historical Event ${i}`,
          participants: [{ person_id: 'per_bulk_000', role: 'principal' }],
        });
        patches.push({
          action: 'create',
          entity_type: 'event',
          entity_id: id,
          data: event,
          summary: `Create ${id}`,
        });
        lookupKeys.push({ entityType: 'event', entityId: id });
      }

      for (let i = 1; i <= 10; i += 1) {
        const edge = {
          from: 'per_bulk_000',
          to: `per_bulk_${String(i).padStart(3, '0')}`,
          relation: 'parent' as const,
        };
        const edgeId = deriveKinshipEdgeId(edge);
        patches.push({
          action: 'create',
          entity_type: 'kinship_edge',
          entity_id: edgeId,
          data: edge,
          summary: `Create kinship ${edgeId}`,
        });
        lookupKeys.push({ entityType: 'kinship_edge', entityId: edgeId });
      }

      let singleGetCalls = 0;
      const originalGetEntity = ports.repository.getEntity.bind(ports.repository);
      ports.repository.getEntity = async (entityType, entityId) => {
        singleGetCalls += 1;
        return originalGetEntity(entityType, entityId);
      };

      const bulkRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            batch_id: 'batch_bulk_125',
            summary: 'addition: Seed 125 synthetic entities',
            has_primary_source: true,
            patches,
          }),
        })
      );
      expect(bulkRes.status).toBe(201);
      expect(singleGetCalls).toBe(0);

      const missingKeys: EntityLookupKey[] = [
        { entityType: 'person', entityId: 'per_does_not_exist' },
        { entityType: 'event', entityId: 'evt_does_not_exist' },
        { entityType: 'kinship_edge', entityId: 'kinship_missing_edge' },
      ];
      const firstLookup = lookupKeys[0];
      if (!firstLookup) throw new Error('Expected lookupKeys[0]');
      const fetched = await getEntitiesBatch([...lookupKeys, firstLookup, ...missingKeys]);
      expect(fetched.size).toBe(128);

      const firstPerson = fetched.get(entityLookupCompositeKey('person', 'per_bulk_000'));
      expect(firstPerson && !('edge' in firstPerson) ? firstPerson.data['full_name'] : null).toBe(
        'Historical Person 0'
      );
      const lastPerson = fetched.get(entityLookupCompositeKey('person', 'per_bulk_094'));
      expect(lastPerson && !('edge' in lastPerson) ? lastPerson.data['full_name'] : null).toBe(
        'Historical Person 94'
      );
      const lastEvent = fetched.get(entityLookupCompositeKey('event', 'evt_bulk_19'));
      expect(lastEvent && !('edge' in lastEvent) ? lastEvent.data['summary'] : null).toBe(
        'Historical Event 19'
      );
      const edgeLookup = lookupKeys[115];
      if (!edgeLookup) throw new Error('Expected lookupKeys[115]');
      const firstEdge = fetched.get(entityLookupCompositeKey('kinship_edge', edgeLookup.entityId));
      expect(firstEdge && 'edge' in firstEdge ? firstEdge.edge.relation : null).toBe('parent');

      for (const missing of missingKeys) {
        const k = entityLookupCompositeKey(missing.entityType, missing.entityId);
        expect(fetched.has(k)).toBe(true);
        expect(fetched.get(k)).toBeNull();
      }

      const living = createSyntheticLivingPerson({ id: 'per_living_batch_01' });
      const livingEvent = createSyntheticEvent({
        id: 'evt_living_batch_01',
        edtf_date: '2016-04-02',
        participants: [{ person_id: living.id, role: 'principal' }],
      });
      const seedLivingRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            batch_id: 'batch_living_seed',
            summary: 'addition: Seed living person and event',
            has_primary_source: false,
            patches: [
              { action: 'create', entity_type: 'person', entity_id: living.id, data: living },
              { action: 'create', entity_type: 'event', entity_id: livingEvent.id, data: livingEvent },
            ],
          }),
        })
      );
      expect(seedLivingRes.status).toBe(201);
      expect(singleGetCalls).toBe(0);

      const forbiddenMediaRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            batch_id: 'batch_living_media_reject',
            summary: 'addition: Attempt media linked to living event',
            has_primary_source: false,
            patches: [
              {
                action: 'create',
                entity_type: 'media',
                entity_id: 'med_living_event_photo',
                data: {
                  id: 'med_living_event_photo',
                  kind: 'document_scan',
                  event_id: livingEvent.id,
                  file: 'media/synthetic/living-event-document.jpg',
                  caption: 'Event document',
                },
              },
            ],
          }),
        })
      );
      expect(forbiddenMediaRes.status).toBe(422);
      const forbiddenBody = (await forbiddenMediaRes.json()) as { error: { code: string } };
      expect(forbiddenBody.error.code).toBe('LIVING_MEDIA_FORBIDDEN');
      expect(singleGetCalls).toBe(0);

      const conflictRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            batch_id: 'batch_stale_conflict',
            summary: 'fix: Attempt stale batch update',
            has_primary_source: true,
            patches: [
              {
                action: 'update',
                entity_type: 'person',
                entity_id: 'per_bulk_000',
                parent_revision_id: 999999,
                merge: true,
                data: { full_name: 'Stale Name' },
              },
            ],
          }),
        })
      );
      expect(conflictRes.status).toBe(409);
      expect(singleGetCalls).toBe(0);

      const revertBulkRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches/batch_bulk_125/revert`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({ summary: 'Revert 125-entity synthetic batch' }),
        })
      );
      expect(revertBulkRes.status).toBe(201);
      expect(singleGetCalls).toBe(0);

      ports.repository.getEntity = originalGetEntity;
      const revertedFirst = await ports.repository.getEntity('person', 'per_bulk_000');
      expect(revertedFirst?.deleted_at).not.toBeNull();
    });
  });

  it('enforces RBAC/CSRF and persists idempotent Steward Review Stamps with batch inheritance without bumping head_revision_id', async () => {
    await withHarness(async ({ ports, server }) => {
      const adminCookie = await seedAdminCookie(ports);
      const person = createSyntheticHistoricalPerson({ id: 'per_review_01', slug: 'review-person' });

      const batchRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({
            batch_id: 'batch_review_target',
            summary: 'addition: Submit batch awaiting steward review',
            has_primary_source: true,
            patches: [
              {
                action: 'create',
                entity_type: 'person',
                entity_id: person.id,
                data: person,
                summary: 'Create person in batch',
              },
              {
                action: 'update',
                entity_type: 'person',
                entity_id: person.id,
                data: { full_name: 'Arthur W. Alder' },
                merge: true,
                summary: 'Update middle initial in batch',
              },
            ],
          }),
        })
      );
      expect(batchRes.status).toBe(201);
      const headBeforeReview = await ports.repository.getHeadRevisionId();
      expect(headBeforeReview).toBe(2);

      // Anonymous caller rejected (401)
      const anonRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/revisions/1/review`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: CONTRACT_TEST_ORIGIN },
          body: JSON.stringify({}),
        })
      );
      expect(anonRes.status).toBe(401);

      // Cross-origin CSRF rejected (403)
      const csrfRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/revisions/1/review`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'https://evil.example.test',
            cookie: adminCookie,
          },
          body: JSON.stringify({}),
        })
      );
      expect(csrfRes.status).toBe(403);

      // Missing revision / batch returns 404
      const missingRevRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/revisions/999/review`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({}),
        })
      );
      expect(missingRevRes.status).toBe(404);

      const missingBatchRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches/batch_nonexistent/review`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({}),
        })
      );
      expect(missingBatchRes.status).toBe(404);

      const missingDelRevRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/revisions/999/review`, {
          method: 'DELETE',
          headers: { origin: CONTRACT_TEST_ORIGIN, cookie: adminCookie },
        })
      );
      expect(missingDelRevRes.status).toBe(404);

      const missingDelBatchRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches/batch_nonexistent/review`, {
          method: 'DELETE',
          headers: { origin: CONTRACT_TEST_ORIGIN, cookie: adminCookie },
        })
      );
      expect(missingDelBatchRes.status).toBe(404);

      // Stamp the batch and confirm both revisions inherit the batch stamp without bumping head_revision_id
      const batchReviewRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches/batch_review_target/review`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({ note: 'Verified against county census roll' }),
        })
      );
      expect(batchReviewRes.status).toBe(200);
      const batchReviewJson = (await batchReviewRes.json()) as {
        review: { target_kind: string; target_id: string; note: string | null };
      };
      expect(batchReviewJson.review.target_kind).toBe('batch');
      expect(batchReviewJson.review.target_id).toBe('batch_review_target');
      expect(batchReviewJson.review.note).toBe('Verified against county census roll');
      expect(await ports.repository.getHeadRevisionId()).toBe(headBeforeReview);

      const listedAfterBatch = await ports.repository.listRevisions({ limit: 10 });
      expect(listedAfterBatch.items.every((r) => r.review?.target_kind === 'batch')).toBe(true);

      // Direct revision stamp overrides batch stamp (including explicit null note not inheriting batch note)
      const directReviewRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/revisions/2/review`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({}),
        })
      );
      expect(directReviewRes.status).toBe(200);

      // Idempotent repeat call updates note cleanly
      const directReviewRepeat = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/revisions/2/review`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
          body: JSON.stringify({ note: null }),
        })
      );
      expect(directReviewRepeat.status).toBe(200);

      const rev2 = await ports.repository.getRevisionById(asRevisionId(2));
      expect(rev2?.review?.target_kind).toBe('revision');
      expect(rev2?.review?.target_id).toBe('2');
      expect(rev2?.review?.note).toBeNull();

      // Deleting direct revision stamp falls back to inherited batch stamp
      const clearRevRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/revisions/2/review`, {
          method: 'DELETE',
          headers: {
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
        })
      );
      expect(clearRevRes.status).toBe(204);
      const rev2AfterClear = await ports.repository.getRevisionById(asRevisionId(2));
      expect(rev2AfterClear?.review?.target_kind).toBe('batch');

      // Deleting batch stamp clears review completely
      const clearBatchRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches/batch_review_target/review`, {
          method: 'DELETE',
          headers: {
            origin: CONTRACT_TEST_ORIGIN,
            cookie: adminCookie,
          },
        })
      );
      expect(clearBatchRes.status).toBe(204);
      const batchAfterClear = await ports.repository.getRevisionsByBatch(asBatchId('batch_review_target'));
      expect(batchAfterClear.every((r) => r.review === undefined)).toBe(true);
    });
  });

  it('batch-resolves active entities by slug or ID via getEntitiesBySlugsBatch while excluding soft-deleted rows and deduplicating keys', async () => {
    await withHarness(async ({ ports, server }) => {
      const cookie = await seedAdminCookie(ports);
      const getEntitiesBySlugsBatch = ports.repository.getEntitiesBySlugsBatch?.bind(ports.repository);
      expect(typeof getEntitiesBySlugsBatch).toBe('function');
      if (!getEntitiesBySlugsBatch) {
        return;
      }

      expect((await getEntitiesBySlugsBatch([])).size).toBe(0);

      const personBySlug = createSyntheticHistoricalPerson({
        id: 'per_slug_hit_01',
        slug: 'slug-hit-person',
        full_name: 'Slug Hit Person',
      });
      const personById = createSyntheticHistoricalPerson({
        id: 'per_id_hit_02',
        slug: 'id-hit-person',
        full_name: 'ID Hit Person',
      });
      const deletedPerson = createSyntheticHistoricalPerson({
        id: 'per_slug_deleted_03',
        slug: 'slug-deleted-person',
        full_name: 'Deleted Person',
      });
      const place = {
        id: 'plc_slug_batch_01',
        slug: 'oakridge-slug-batch',
        name: 'Oakridge',
        full_name: 'Oakridge, Ohio',
        place_type: 'town' as const,
        lat: 40.1,
        lng: -82.9,
        parent_id: null,
      };
      const narrative = {
        id: 'nar_slug_batch_01',
        slug: 'mill-slug-batch',
        title: 'Mill Slug Batch Story',
        kind: 'family_story' as const,
        body_md: 'Synthetic story body.',
        person_ids: [personBySlug.id],
        place_ids: [place.id],
        event_ids: [],
        source_ids: [],
      };

      const seedSlugRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            batch_id: 'batch_slug_lookup_seed',
            summary: 'addition: Seed entities for getEntitiesBySlugsBatch contract test',
            has_primary_source: true,
            patches: [
              { action: 'create', entity_type: 'person', entity_id: personBySlug.id, data: personBySlug },
              { action: 'create', entity_type: 'person', entity_id: personById.id, data: personById },
              { action: 'create', entity_type: 'person', entity_id: deletedPerson.id, data: deletedPerson },
              { action: 'create', entity_type: 'place', entity_id: place.id, data: place },
              { action: 'create', entity_type: 'narrative', entity_id: narrative.id, data: narrative },
            ],
          }),
        })
      );
      expect(seedSlugRes.status).toBe(201);

      const deletedCurrent = await ports.repository.getEntity('person', deletedPerson.id);
      expect(deletedCurrent).not.toBeNull();
      const softDeleteRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person/${deletedPerson.id}`, {
          method: 'DELETE',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            expected_parent_revision_id: deletedCurrent?.current_revision_id,
            summary: 'Soft-delete person for slug batch test',
          }),
        })
      );
      expect(softDeleteRes.status).toBe(200);

      const slugKeys: EntitySlugLookupKey[] = [
        { entityType: 'person', slugOrId: personBySlug.slug },
        { entityType: 'person', slugOrId: personBySlug.slug }, // duplicate key
        { entityType: 'person', slugOrId: personById.id }, // ID hit
        { entityType: 'place', slugOrId: place.slug }, // place slug hit
        { entityType: 'place', slugOrId: place.id }, // place ID hit
        { entityType: 'narrative', slugOrId: narrative.slug }, // narrative slug hit
        { entityType: 'narrative', slugOrId: narrative.id }, // narrative ID hit
        { entityType: 'person', slugOrId: deletedPerson.slug }, // soft-deleted by slug
        { entityType: 'person', slugOrId: deletedPerson.id }, // soft-deleted by ID
        { entityType: 'person', slugOrId: 'missing-slug-person' }, // missing slug
        { entityType: 'place', slugOrId: 'missing-slug-place' }, // missing place
        { entityType: 'narrative', slugOrId: 'missing-slug-narrative' }, // missing narrative
      ];
      const slugResults = await getEntitiesBySlugsBatch(slugKeys);
      expect(slugResults.size).toBe(11);
      expect(slugResults.get(entitySlugLookupCompositeKey('person', personBySlug.slug))?.entity_id).toBe(
        personBySlug.id
      );
      expect(slugResults.get(entitySlugLookupCompositeKey('person', personById.id))?.slug).toBe(
        personById.slug
      );
      expect(slugResults.get(entitySlugLookupCompositeKey('place', place.slug))?.entity_id).toBe(place.id);
      expect(slugResults.get(entitySlugLookupCompositeKey('place', place.id))?.slug).toBe(place.slug);
      expect(slugResults.get(entitySlugLookupCompositeKey('narrative', narrative.slug))?.entity_id).toBe(
        narrative.id
      );
      expect(slugResults.get(entitySlugLookupCompositeKey('narrative', narrative.id))?.slug).toBe(
        narrative.slug
      );
      expect(slugResults.get(entitySlugLookupCompositeKey('person', deletedPerson.slug))).toBeNull();
      expect(slugResults.get(entitySlugLookupCompositeKey('person', deletedPerson.id))).toBeNull();
      expect(slugResults.get(entitySlugLookupCompositeKey('person', 'missing-slug-person'))).toBeNull();
      expect(slugResults.get(entitySlugLookupCompositeKey('place', 'missing-slug-place'))).toBeNull();
      expect(slugResults.get(entitySlugLookupCompositeKey('narrative', 'missing-slug-narrative'))).toBeNull();

      // Precedence parity between InMemory and D1 on slug-vs-id conflicts and soft-deleted shadow rows:
      // Active slug match must beat active entity_id match, and soft-deleting the slug holder must
      // fall through cleanly to the active entity_id match.
      const sharedToken = 'per_conflict_token_01';
      const personIdHolder = createSyntheticHistoricalPerson({
        id: sharedToken,
        slug: 'conflict-id-holder-slug',
        full_name: 'Conflict ID Holder',
      });
      const personSlugHolder = createSyntheticHistoricalPerson({
        id: 'per_conflict_slug_holder_02',
        slug: sharedToken,
        full_name: 'Conflict Slug Holder',
      });
      const seedConflictRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/batches`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            batch_id: 'batch_slug_conflict_precedence',
            summary: 'addition: Seed slug-vs-id conflict parity rows',
            has_primary_source: true,
            patches: [
              {
                action: 'create',
                entity_type: 'person',
                entity_id: personIdHolder.id,
                data: personIdHolder,
              },
              {
                action: 'create',
                entity_type: 'person',
                entity_id: personSlugHolder.id,
                data: personSlugHolder,
              },
            ],
          }),
        })
      );
      expect(seedConflictRes.status).toBe(201);

      const singleConflictBeforeDelete = await ports.repository.getEntityBySlug?.('person', sharedToken);
      const batchConflictBeforeDelete = await getEntitiesBySlugsBatch([
        { entityType: 'person', slugOrId: sharedToken },
      ]);
      expect(singleConflictBeforeDelete?.entity_id).toBe(personSlugHolder.id);
      expect(
        batchConflictBeforeDelete.get(entitySlugLookupCompositeKey('person', sharedToken))?.entity_id
      ).toBe(personSlugHolder.id);

      // Soft-delete the slug holder; both single and batch lookups must now resolve the active ID holder.
      const slugHolderCurrent = await ports.repository.getEntity('person', personSlugHolder.id);
      expect(slugHolderCurrent).not.toBeNull();
      const deleteSlugHolderRes = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/entities/person/${personSlugHolder.id}`, {
          method: 'DELETE',
          headers: {
            'content-type': 'application/json',
            origin: CONTRACT_TEST_ORIGIN,
            cookie,
          },
          body: JSON.stringify({
            expected_parent_revision_id: slugHolderCurrent?.current_revision_id,
            summary: 'Soft-delete slug holder to verify fallback to active ID holder',
          }),
        })
      );
      expect(deleteSlugHolderRes.status).toBe(200);

      const singleConflictAfterDelete = await ports.repository.getEntityBySlug?.('person', sharedToken);
      const batchConflictAfterDelete = await getEntitiesBySlugsBatch([
        { entityType: 'person', slugOrId: sharedToken },
      ]);
      expect(singleConflictAfterDelete?.entity_id).toBe(personIdHolder.id);
      expect(
        batchConflictAfterDelete.get(entitySlugLookupCompositeKey('person', sharedToken))?.entity_id
      ).toBe(personIdHolder.id);
    });
  });
}
