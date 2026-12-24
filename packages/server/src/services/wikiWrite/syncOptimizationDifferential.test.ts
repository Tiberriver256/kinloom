import {
  type AtomicMutationOp,
  asBatchId,
  asRevisionId,
  BatchSubmissionSchema,
  type BundleCache,
  type CachedBundleObject,
  type EntityType,
  extractCollectionsFromSnapshot,
  filterMediaForPrivacy,
  parseEntityPayload,
  parseKinloomConfig,
  redactSingleRawPerson,
  resolveEffectiveLiving,
  type StoredEntityRow,
  sanitizeRawEventForWrite,
  toEntityPayload,
} from '@kinloom/core';
import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { BundleReadService, type BundleReadTelemetry } from '../bundleReadService.js';
import { tryFastValidateBatchSubmission } from './batchCompiler.js';

const TEST_CONFIG = parseKinloomConfig({
  site: {
    familyName: 'Alder',
    title: 'Alder Family Archive',
    gedcomSourceName: 'ALDER_DIFF_TEST',
  },
  privacy: {
    livingCutoffYears: 100,
    referenceYear: 2026,
    privateModeShowsBirthYear: true,
    privateModeShowsBirthDate: false,
    stripLivingPortraits: true,
    stripLivingResidenceSpans: true,
    markGedcomLivingConfidential: true,
  },
});

const VALID_ENTITY_TYPES: readonly EntityType[] = [
  'person',
  'event',
  'place',
  'source',
  'media',
  'narrative',
  'kinship_edge',
];

describe('server sync optimization property & differential tests', () => {
  it('differential: tryFastValidateBatchSubmission matches BatchSubmissionSchema.parse on valid and invalid inputs', async () => {
    const validPatchArb = fc.oneof(
      fc.record({
        action: fc.constant('create'),
        entity_type: fc.constantFrom<EntityType>(...VALID_ENTITY_TYPES),
        entity_id: fc.string({ minLength: 1, maxLength: 12 }),
        data: fc.dictionary(
          fc.constantFrom('a', 'b', 'id'),
          fc.oneof(fc.string(), fc.boolean(), fc.integer())
        ),
        summary: fc.option(fc.string({ minLength: 3, maxLength: 20 }), { nil: undefined }),
        has_primary_source: fc.option(fc.boolean(), { nil: undefined }),
      }),
      fc.record({
        action: fc.constant('update'),
        entity_type: fc.constantFrom<EntityType>(...VALID_ENTITY_TYPES),
        entity_id: fc.string({ minLength: 1, maxLength: 12 }),
        parent_revision_id: fc.option(fc.integer({ min: 1, max: 1000 }), { nil: undefined }),
        data: fc.dictionary(
          fc.constantFrom('a', 'b', 'id'),
          fc.oneof(fc.string(), fc.boolean(), fc.integer())
        ),
        merge: fc.option(fc.boolean(), { nil: undefined }),
        summary: fc.option(fc.string({ minLength: 3, maxLength: 20 }), { nil: undefined }),
        has_primary_source: fc.option(fc.boolean(), { nil: undefined }),
      }),
      fc.record({
        action: fc.constant('delete'),
        entity_type: fc.constantFrom<EntityType>(...VALID_ENTITY_TYPES),
        entity_id: fc.string({ minLength: 1, maxLength: 12 }),
        parent_revision_id: fc.option(fc.integer({ min: 1, max: 1000 }), { nil: undefined }),
        summary: fc.option(fc.string({ minLength: 3, maxLength: 20 }), { nil: undefined }),
      }),
      fc.record({
        action: fc.constant('restore'),
        entity_type: fc.constantFrom<EntityType>(...VALID_ENTITY_TYPES),
        entity_id: fc.string({ minLength: 1, maxLength: 12 }),
        parent_revision_id: fc.option(fc.integer({ min: 1, max: 1000 }), { nil: undefined }),
        data: fc.option(fc.dictionary(fc.constantFrom('a', 'b'), fc.oneof(fc.string(), fc.boolean())), {
          nil: undefined,
        }),
        summary: fc.option(fc.string({ minLength: 3, maxLength: 20 }), { nil: undefined }),
      })
    );

    const candidateSubmissionArb = fc.record({
      batch_id: fc.oneof(fc.string({ minLength: 1, maxLength: 16 }), fc.constant(''), fc.constant(42)),
      batch_group_id: fc.option(fc.oneof(fc.string({ minLength: 1, maxLength: 12 }), fc.constant('')), {
        nil: undefined,
      }),
      author_type: fc.option(fc.constantFrom('human', 'agent', 'system_seed', 'invalid_author'), {
        nil: undefined,
      }),
      change_kind: fc.option(
        fc.constantFrom('addition', 'story', 'research', 'fix', 'chore', 'invalid_kind'),
        { nil: undefined }
      ),
      title: fc.option(
        fc.oneof(
          fc.constant('   Valid trimmed title   '),
          fc.constant('abc'),
          fc.string({ minLength: 5, maxLength: 24 }),
          fc.constant('x'.repeat(125))
        ),
        { nil: undefined }
      ),
      notes: fc.option(fc.oneof(fc.constant(null), fc.constant('  some note  '), fc.constant(123)), {
        nil: undefined,
      }),
      include_in_digest: fc.option(fc.oneof(fc.boolean(), fc.constant('yes')), { nil: undefined }),
      summary: fc.option(fc.oneof(fc.string({ minLength: 3, maxLength: 30 }), fc.constant('ab')), {
        nil: undefined,
      }),
      has_primary_source: fc.option(fc.oneof(fc.boolean(), fc.constant('true')), { nil: undefined }),
      patches: fc.oneof(
        fc.array(validPatchArb, { minLength: 1, maxLength: 4 }),
        fc.constant([]),
        fc.constant([{ action: 'bad_action', entity_type: 'person', entity_id: 'p1' }])
      ),
      extra_unknown_key: fc.option(fc.constant('should-be-stripped'), { nil: undefined }),
    });

    await fc.assert(
      fc.property(candidateSubmissionArb, (raw) => {
        const fast = tryFastValidateBatchSubmission(raw);
        const zod = BatchSubmissionSchema.safeParse(raw);
        if (fast !== null) {
          expect(zod.success).toBe(true);
          if (zod.success) {
            expect(fast).toEqual(zod.data);
          }
        } else {
          // Ensure fast-path covers every valid submission (no silent fallback on valid modern v1 batches)
          expect(zod.success).toBe(false);
        }
      }),
      { numRuns: 350 }
    );
  });

  it('differential: optimized exportSnapshot matches reference full extractCollectionsFromSnapshot redaction oracle', async () => {
    const archiveGenArb = fc.record({
      peopleFlags: fc.array(
        fc.record({
          isLiving: fc.boolean(),
          recentBirth: fc.boolean(),
          hasDeath: fc.boolean(),
        }),
        { minLength: 2, maxLength: 6 }
      ),
      eventCount: fc.integer({ min: 1, max: 6 }),
      mediaCount: fc.integer({ min: 1, max: 6 }),
      useLegacyMediaPersonId: fc.boolean(),
    });

    await fc.assert(
      fc.property(archiveGenArb, async (spec) => {
        const ports = createInMemoryServerPorts(TEST_CONFIG);
        const ops = [];
        const nowIso = '2026-12-08T00:00:00.000Z';

        ops.push({
          action: 'create' as const,
          entity_type: 'place' as const,
          entity_id: 'plc_1',
          expected_parent_revision_id: null,
          before_json: null,
          after_json: parseEntityPayload('place', {
            id: 'plc_1',
            slug: 'cedar-falls',
            name: 'Cedar Falls',
            full_name: 'Cedar Falls, IA',
            place_type: 'town',
            parent_id: null,
            lat: 42.5,
            lng: -92.4,
            has_primary_source: true,
          }),
          has_primary_source: true,
          summary: 'seed place',
        });

        ops.push({
          action: 'create' as const,
          entity_type: 'source' as const,
          entity_id: 'src_1',
          expected_parent_revision_id: null,
          before_json: null,
          after_json: parseEntityPayload('source', {
            id: 'src_1',
            source_type: 'census',
            repository: 'NARA',
            citation: '1900 Census',
            has_primary_source: true,
          }),
          has_primary_source: true,
          summary: 'seed source',
        });

        const personIds: string[] = [];
        for (let i = 0; i < spec.peopleFlags.length; i += 1) {
          const pf = spec.peopleFlags[i]!;
          const pid = `per_${i}`;
          personIds.push(pid);
          ops.push({
            action: 'create' as const,
            entity_type: 'person' as const,
            entity_id: pid,
            expected_parent_revision_id: null,
            before_json: null,
            after_json: parseEntityPayload('person', {
              id: pid,
              slug: `person-${i}`,
              full_name: `Person ${i} Alder`,
              given_name: `Person${i}`,
              surname: 'Alder',
              alt_names: [],
              sex: i % 2 === 0 ? 'M' : 'F',
              is_living: pf.isLiving,
              lineage_group: 'ancestor',
              branch: 'alder',
              birth_edtf: pf.recentBirth ? '1995-04-12' : '1860-02-10',
              death_edtf: pf.hasDeath ? '1935-08-01' : '',
              portrait_url: `/media/portrait-${i}.jpg`,
              has_primary_source: true,
            }),
            has_primary_source: true,
            summary: 'seed person',
          });
        }

        const eventIds: string[] = [];
        for (let i = 0; i < spec.eventCount; i += 1) {
          const eid = `evt_${i}`;
          eventIds.push(eid);
          const pid = personIds[i % personIds.length]!;
          ops.push({
            action: 'create' as const,
            entity_type: 'event' as const,
            entity_id: eid,
            expected_parent_revision_id: null,
            before_json: null,
            after_json: parseEntityPayload('event', {
              id: eid,
              scope: 'family',
              event_kind: 'point_event',
              title: `Event ${i}`,
              summary: `Detailed summary ${i}`,
              edtf_date: '1920-05-01',
              place_id: 'plc_1',
              participants: [{ person_id: pid, role: 'subject' }],
              sources: [{ source_id: 'src_1', confidence: 'high' }],
              has_primary_source: true,
            }),
            has_primary_source: true,
            summary: 'seed event',
          });
        }

        for (let i = 0; i < spec.mediaCount; i += 1) {
          const mid = `med_${i}`;
          const pid = personIds[i % personIds.length]!;
          const eid = eventIds[i % eventIds.length]!;
          const rawMedia = spec.useLegacyMediaPersonId
            ? {
                id: mid,
                file: `/media/m-${i}.jpg`,
                kind: 'portrait',
                caption: `Media ${i}`,
                person_id: pid,
                person_ids: [pid],
                event_id: eid,
                source_id: 'src_1',
                has_primary_source: true,
              }
            : {
                id: mid,
                file: `/media/m-${i}.jpg`,
                kind: 'document_scan',
                caption: `Media ${i}`,
                person_ids: [pid],
                event_id: eid,
                source_id: 'src_1',
                has_primary_source: true,
              };
          ops.push({
            action: 'create' as const,
            entity_type: 'media' as const,
            entity_id: mid,
            expected_parent_revision_id: null,
            before_json: null,
            after_json: parseEntityPayload('media', rawMedia),
            has_primary_source: true,
            summary: 'seed media',
          });
        }

        await ports.repository.commitAtomicMutations({
          batch_id: asBatchId('seed-diff'),
          author: { author_id: 'a1', author_name: 'Tester', author_type: 'system_seed' },
          nowIso,
          operations: ops,
        });

        const service = new BundleReadService({
          repository: ports.repository,
          bundleCache: ports.bundleCache,
          clock: ports.clock,
          siteConfig: TEST_CONFIG,
        });

        const actualRes = await service.exportSnapshot({ ifNoneMatch: null });
        expect(actualRes.status).toBe('ok');
        if (actualRes.status !== 'ok') return;

        // Reference oracle using full extractCollectionsFromSnapshot + applyExportPrivacy
        const rawSnapshot = await ports.repository.loadActiveSnapshot();
        const collections = extractCollectionsFromSnapshot(rawSnapshot);
        const referenceYear = ports.clock.currentYear();
        const livingIds = new Set<string>();
        const redactedPeople = collections.people.map((p) => {
          if (resolveEffectiveLiving(p, TEST_CONFIG.privacy, referenceYear)) {
            livingIds.add(p.id);
          }
          return redactSingleRawPerson(p, 'private', {
            privacy: TEST_CONFIG.privacy,
            referenceYear,
          });
        });
        const redactedEvents = collections.events.map((ev) =>
          sanitizeRawEventForWrite(ev, livingIds, TEST_CONFIG.privacy)
        );
        const peopleMap = new Map(redactedPeople.map((p) => [p.id, p]));
        const eventsMap = new Map(redactedEvents.map((e) => [e.id, e]));
        const redactedMedia = filterMediaForPrivacy(collections.media, peopleMap, eventsMap, {
          stripLivingPortraits: TEST_CONFIG.privacy.stripLivingPortraits,
        });
        const mediaMap = new Map(redactedMedia.map((m) => [m.id, m]));

        const expectedEntities: StoredEntityRow[] = [];
        for (const row of rawSnapshot.entities) {
          if (row.entity_type === 'person') {
            const p = peopleMap.get(row.entity_id);
            if (p) expectedEntities.push({ ...row, data: toEntityPayload(p) });
          } else if (row.entity_type === 'event') {
            const e = eventsMap.get(row.entity_id);
            if (e) expectedEntities.push({ ...row, data: toEntityPayload(e) });
          } else if (row.entity_type === 'media') {
            const m = mediaMap.get(row.entity_id);
            if (m) expectedEntities.push({ ...row, data: toEntityPayload(m) });
          } else {
            expectedEntities.push(structuredClone(row));
          }
        }

        expect(actualRes.snapshot.entities).toEqual(expectedEntities);
        expect(actualRes.snapshot.kinship).toEqual(rawSnapshot.kinship);
      }),
      { numRuns: 80 }
    );
  });

  it('property: copy-on-write commitAtomicMutations rolls back atomically on mid-batch conflict and keeps living index exact', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }),
        fc.boolean(),
        async (livingFlags, injectConflict) => {
          const ports = createInMemoryServerPorts(TEST_CONFIG);
          const author = { author_id: 'a1', author_name: 'Author', author_type: 'agent' as const };
          const nowIso = '2026-12-08T00:00:00.000Z';

          // Seed initial source that we can conflict against
          await ports.repository.commitAtomicMutations({
            batch_id: asBatchId('init'),
            author,
            nowIso,
            operations: [
              {
                action: 'create',
                entity_type: 'source',
                entity_id: 'src_existing',
                expected_parent_revision_id: null,
                before_json: null,
                after_json: {
                  id: 'src_existing',
                  source_type: 'census',
                  repository: 'NARA',
                  citation: 'Initial',
                  has_primary_source: true,
                },
                has_primary_source: true,
                summary: 'seed source',
              },
            ],
          });

          const beforeSnap = await ports.repository.loadActiveSnapshot();
          const beforeLiving = await ports.repository.getLivingPersonIds();
          const beforeHead = await ports.repository.getHeadRevisionId();

          const batchOps: AtomicMutationOp[] = livingFlags.map((isLiving, idx) => ({
            action: 'create',
            entity_type: 'person',
            entity_id: `per_cow_${idx}`,
            expected_parent_revision_id: null,
            before_json: null,
            after_json: {
              id: `per_cow_${idx}`,
              slug: `cow-${idx}`,
              full_name: `Cow Person ${idx}`,
              given_name: `Cow${idx}`,
              surname: 'Alder',
              alt_names: [],
              sex: 'U',
              is_living: isLiving,
              lineage_group: 'ancestor',
              branch: 'alder',
              birth_edtf: isLiving ? '1992' : '1850',
              death_edtf: isLiving ? '' : '1920',
              portrait_url: null,
              has_primary_source: true,
            },
            has_primary_source: true,
            summary: 'add person',
          }));

          if (injectConflict) {
            batchOps.push({
              action: 'update',
              entity_type: 'source',
              entity_id: 'src_existing',
              expected_parent_revision_id: asRevisionId(999), // stale parent!
              before_json: null,
              after_json: {
                id: 'src_existing',
                source_type: 'census',
                repository: 'NARA',
                citation: 'Conflicting edit',
                has_primary_source: true,
              },
              has_primary_source: true,
              summary: 'stale update',
            });
          }

          const res = await ports.repository.commitAtomicMutations({
            batch_id: asBatchId('cow-batch'),
            author,
            nowIso,
            operations: batchOps,
          });

          if (injectConflict) {
            expect(res.kind).toBe('conflict');
            // Complete rollback invariant: zero side effects leaked into entities, personKeys, or revisions
            expect(await ports.repository.loadActiveSnapshot()).toEqual(beforeSnap);
            expect([...(await ports.repository.getLivingPersonIds())]).toEqual([...beforeLiving]);
            expect(await ports.repository.getHeadRevisionId()).toBe(beforeHead);
          } else {
            expect(res.kind).toBe('committed');
            const living = await ports.repository.getLivingPersonIds();
            const expectedLiving = livingFlags
              .map((flag, idx) => (flag ? `per_cow_${idx}` : null))
              .filter((id): id is string => id !== null);
            expect([...living].toSorted()).toEqual(expectedLiving.toSorted());
          }
        }
      ),
      { numRuns: 80 }
    );
  });

  it('BundleReadService.getBundle uses getCachedFromMemo on warm hits/304s, falls back on stale memo, and runs cold reads in parallel', async () => {
    const ports = createInMemoryServerPorts(TEST_CONFIG);
    const spans: string[] = [];
    let cacheStatus: string | null = null;
    let bundleRev: number | null = null;
    const telemetry: BundleReadTelemetry = {
      now: () => 100,
      recordSpan: (span) => {
        spans.push(span);
      },
      setCacheStatus: (status) => {
        cacheStatus = status;
      },
      setBundleRevision: (rev) => {
        bundleRev = rev;
      },
    };

    let headRev = asRevisionId(5);
    const mockRepo = {
      ...ports.repository,
      getHeadRevisionId: vi.fn(async () => headRev),
    };

    const warmObj: CachedBundleObject = {
      etag: '"r5-abcd1234"',
      revision_id: asRevisionId(5),
      body: '{"meta":{"revision_id":5}}',
      byteLength: 25,
      generated_at: '2026-12-08T15:00:00.000Z',
    };
    const freshObj: CachedBundleObject = {
      etag: '"r6-abcd1234"',
      revision_id: asRevisionId(6),
      body: '{"meta":{"revision_id":6}}',
      byteLength: 25,
      generated_at: '2026-12-08T15:05:00.000Z',
    };

    let warm = true;
    const memoRev = asRevisionId(5);
    const getCachedSpy = vi.fn(async () => ({ status: 'hit' as const, object: freshObj }));
    const mockCache: BundleCache = {
      hasWarmMemo: () => warm,
      getCachedFromMemo: (ifNoneMatch, expectedRevisionId) => {
        if (!warm || memoRev < expectedRevisionId) {
          return { status: 'miss' };
        }
        if (ifNoneMatch === warmObj.etag) {
          return { status: 'not_modified', etag: warmObj.etag };
        }
        return { status: 'hit', object: warmObj };
      },
      getCached: getCachedSpy,
      rebuildAndStore: vi.fn(async () => freshObj),
    };

    const service = new BundleReadService({
      repository: mockRepo,
      bundleCache: mockCache,
      clock: ports.clock,
      siteConfig: TEST_CONFIG,
    });

    // Warm hit: skips getCached()
    spans.length = 0;
    const hitRes = await service.getBundle({ ifNoneMatch: null, telemetry });
    expect(hitRes).toEqual({ status: 'hit', object: warmObj });
    expect(getCachedSpy).not.toHaveBeenCalled();
    expect(spans).toEqual(['d1']);
    expect(cacheStatus).toBe('hit');
    expect(bundleRev).toBe(5);

    // Warm 304: skips getCached()
    spans.length = 0;
    const notModRes = await service.getBundle({ ifNoneMatch: warmObj.etag, telemetry });
    expect(notModRes).toEqual({ status: 'not_modified', etag: warmObj.etag });
    expect(getCachedSpy).not.toHaveBeenCalled();
    expect(spans).toEqual(['d1']);
    expect(cacheStatus).toBe('not_modified');
    expect(bundleRev).toBe(5);

    // Stale memo (memoRev < headRev): falls back to getCached()
    headRev = asRevisionId(6);
    spans.length = 0;
    const staleRes = await service.getBundle({ ifNoneMatch: null, telemetry });
    expect(staleRes).toEqual({ status: 'hit', object: freshObj });
    expect(getCachedSpy).toHaveBeenCalledTimes(1);
    expect(spans).toEqual(['d1', 'r2']);
    expect(cacheStatus).toBe('hit');
    expect(bundleRev).toBe(6);

    // Cold isolate (hasWarmMemo === false): D1 and R2 run in parallel
    warm = false;
    let resolveD1!: (rev: ReturnType<typeof asRevisionId>) => void;
    let r2InvokedWhileD1Pending = false;
    mockRepo.getHeadRevisionId.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveD1 = resolve;
        })
    );
    getCachedSpy.mockImplementationOnce(async () => {
      r2InvokedWhileD1Pending = true;
      resolveD1(asRevisionId(6));
      return { status: 'hit', object: freshObj };
    });
    const coldRes = await service.getBundle({ ifNoneMatch: null, telemetry });
    expect(r2InvokedWhileD1Pending).toBe(true);
    expect(coldRes).toEqual({ status: 'hit', object: freshObj });
  });
});
