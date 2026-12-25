import {
  asBatchId,
  asRevisionId,
  entityLookupCompositeKey,
  entitySlugLookupCompositeKey,
  MAX_KINSHIP_OG_EDGES,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import { createD1ArchiveRepository } from '../d1Repository.js';
import { D1EntityReadStore } from './entityReadStore.js';
import { getD1SchemaCapability, setD1SchemaCapability } from './schemaCapabilities.js';

interface RecordedStatement {
  readonly sql: string;
  readonly args: unknown[];
}

interface MockD1Handlers {
  readonly first?: (sql: string, args: unknown[]) => unknown;
  readonly all?: (sql: string, args: unknown[]) => { results: unknown[] };
  readonly run?: (sql: string, args: unknown[]) => { meta?: { changes?: number } };
  readonly batch?: (stmts: RecordedStatement[]) => Array<{ results: unknown[] }>;
}

function makeMockD1(handlers: MockD1Handlers): {
  db: D1Database;
  calls: {
    first: RecordedStatement[];
    all: RecordedStatement[];
    run: RecordedStatement[];
    batch: RecordedStatement[][];
  };
} {
  const calls = {
    first: [] as RecordedStatement[],
    all: [] as RecordedStatement[],
    run: [] as RecordedStatement[],
    batch: [] as RecordedStatement[][],
  };

  const prepare = (sql: string): D1PreparedStatement => {
    const createBound = (args: unknown[]): D1PreparedStatement => {
      const stmt = {
        _sql: sql,
        _args: args,
        bind: (...nextArgs: unknown[]) => createBound(nextArgs),
        first: async () => {
          calls.first.push({ sql, args });
          return handlers.first ? handlers.first(sql, args) : null;
        },
        all: async () => {
          calls.all.push({ sql, args });
          return handlers.all ? handlers.all(sql, args) : { results: [] };
        },
        run: async () => {
          calls.run.push({ sql, args });
          return handlers.run ? handlers.run(sql, args) : { meta: { changes: 0 } };
        },
      };
      return stmt as unknown as D1PreparedStatement;
    };
    return createBound([]);
  };

  const db = {
    prepare,
    batch: async (stmts: readonly D1PreparedStatement[]) => {
      const unpacked = stmts.map((s) => {
        const internal = s as unknown as { _sql: string; _args: unknown[] };
        return { sql: internal._sql, args: internal._args };
      });
      calls.batch.push(unpacked);
      return handlers.batch ? handlers.batch(unpacked) : unpacked.map(() => ({ results: [] }));
    },
  } as unknown as D1Database;

  return { db, calls };
}

const FIXED_CLOCK = {
  now: () => new Date('2026-12-25T00:00:00Z'),
  nowIso: () => '2026-12-25T00:00:00Z',
  currentYear: () => 2026,
};

function makeEntityRow(overrides: {
  entity_type: string;
  entity_id: string;
  slug?: string | null;
  data?: Record<string, unknown>;
  current_revision_id?: number;
  has_primary_source?: number;
  deleted_at?: string | null;
  updated_at?: string;
}) {
  return {
    entity_type: overrides.entity_type,
    entity_id: overrides.entity_id,
    slug: overrides.slug ?? null,
    data_json: JSON.stringify(overrides.data ?? { id: overrides.entity_id }),
    current_revision_id: overrides.current_revision_id ?? 1,
    has_primary_source: overrides.has_primary_source ?? 1,
    deleted_at: overrides.deleted_at ?? null,
    updated_at: overrides.updated_at ?? '2026-12-25T00:00:00Z',
  };
}

function makeRevisionRow(overrides?: Record<string, unknown>) {
  return {
    revision_id: 10,
    batch_id: 'batch-1',
    entity_type: 'person',
    entity_id: 'per-sidney',
    parent_revision_id: 9,
    action: 'update',
    reverted_revision_id: null,
    author_id: 'alex@example.com',
    author_name: 'Alex Garcia',
    author_type: 'human',
    summary: 'Updated biography for Sidney Jones',
    has_primary_source: 1,
    change_kind: 'story',
    include_in_digest: 1,
    before_json: '{}',
    after_json: '{}',
    created_at: '2026-12-25T00:00:00Z',
    ...overrides,
  };
}

function makeBatchRow(overrides?: Record<string, unknown>) {
  return {
    batch_id: 'batch-1',
    batch_group_id: null,
    change_kind: 'research',
    title: 'Initial research batch',
    notes: 'Notes for archive.example.com',
    include_in_digest: 1,
    revision_count: 2,
    author_id: 'steward@example.org',
    author_name: 'Morgan Lee',
    author_type: 'human',
    reverted_at: null,
    updated_at: null,
    updated_by: null,
    created_at: '2026-12-20T00:00:00Z',
    ...overrides,
  };
}

function makeMissingChangesetError(): Error {
  return new Error('D1_ERROR', { cause: new Error('no such table: revision_batches') });
}

function makeMissingMediaRefsError(): Error {
  return new Error('D1_ERROR', { cause: new Error('no such table: media_url_references') });
}

function makeMissingPortraitLinksError(): Error {
  return new Error('D1_ERROR', { cause: new Error('no such table: portrait_media_links') });
}

describe('D1EntityReadStore hardening and edge branches', () => {
  it('resolves getEntitiesBySlugsBatch with active slug priority, id fallback, deduplication, and type guards', async () => {
    const slugWinner = makeEntityRow({
      entity_type: 'person',
      entity_id: 'per-slug-winner',
      slug: 'sidney-jones',
      data: { id: 'per-slug-winner', name: 'Sidney Jones' },
    });
    const idCollisionLoser = makeEntityRow({
      entity_type: 'person',
      entity_id: 'sidney-jones',
      slug: 'other-slug',
      data: { id: 'sidney-jones', name: 'Taylor Brown' },
    });
    const idFallbackWinner = makeEntityRow({
      entity_type: 'place',
      entity_id: 'plc-riverdale',
      slug: null,
      data: { id: 'plc-riverdale', name: 'Riverdale' },
    });
    const unexpectedEvent = makeEntityRow({
      entity_type: 'event',
      entity_id: 'evt-ignored',
      slug: 'ignored',
    });
    const nullSlugRow = makeEntityRow({
      entity_type: 'narrative',
      entity_id: 'nar-1',
      slug: null,
    });

    const { db, calls } = makeMockD1({
      batch: (stmts) =>
        stmts.map((stmt) => {
          if (stmt.sql.includes('AND e.slug = json_extract')) {
            return { results: [slugWinner, unexpectedEvent, nullSlugRow] };
          }
          if (stmt.sql.includes('AND e.entity_id = json_extract')) {
            return {
              results: [
                idCollisionLoser,
                idFallbackWinner,
                makeEntityRow({ entity_type: 'person', entity_id: 'unrequested-id', slug: 'unrequested' }),
              ],
            };
          }
          return { results: [] };
        }),
    });

    const store = new D1EntityReadStore(db, undefined, FIXED_CLOCK);

    expect(await store.getEntitiesBySlugsBatch([])).toEqual(new Map());
    expect(calls.batch).toHaveLength(0);

    const results = await store.getEntitiesBySlugsBatch([
      { entityType: 'person', slugOrId: 'sidney-jones' },
      { entityType: 'person', slugOrId: 'sidney-jones' },
      { entityType: 'place', slugOrId: 'plc-riverdale' },
      { entityType: 'narrative', slugOrId: 'missing-nar' },
    ]);

    expect(calls.batch).toHaveLength(1);
    expect(results.get(entitySlugLookupCompositeKey('person', 'sidney-jones'))?.entity_id).toBe(
      'per-slug-winner'
    );
    expect(results.get(entitySlugLookupCompositeKey('place', 'plc-riverdale'))?.entity_id).toBe(
      'plc-riverdale'
    );
    expect(results.get(entitySlugLookupCompositeKey('narrative', 'missing-nar'))).toBeNull();
  });

  it('handles prefetchWriteContext checkBatchId for found, missing, changeset schema fallback, and non-schema errors', async () => {
    let headRev = 5;
    let batchFound = true;
    let throwMissingChangeset = false;

    const { db, calls } = makeMockD1({
      batch: (stmts) => {
        if (throwMissingChangeset && stmts.some((s) => s.sql.includes('FROM revision_batches'))) {
          throw makeMissingChangesetError();
        }
        return stmts.map((stmt) => {
          if (stmt.sql.includes('MAX(revision_id)')) {
            return { results: [{ head_revision_id: headRev }] };
          }
          if (stmt.sql.includes('FROM revision_batches')) {
            return { results: batchFound ? [{ found: 1 }] : [] };
          }
          if (stmt.sql.includes("WHERE entity_type = 'person' AND deleted_at IS NULL")) {
            return { results: [{ entity_id: 'per-alex', is_living: 1, birth_edtf: '1992', death_edtf: '' }] };
          }
          return { results: [] };
        });
      },
    });

    const store = new D1EntityReadStore(db, undefined, FIXED_CLOCK);

    const existing = await store.prefetchWriteContext([], { checkBatchId: asBatchId('batch-exists') });
    expect(existing.batchIdExists).toBe(true);
    expect(existing.livingPersonIds.has('per-alex')).toBe(true);

    batchFound = false;
    headRev = 6;
    const missing = await store.prefetchWriteContext([], { checkBatchId: asBatchId('batch-absent') });
    expect(missing.batchIdExists).toBe(false);

    throwMissingChangeset = true;
    const fallback = await store.prefetchWriteContext([], { checkBatchId: asBatchId('batch-legacy') });
    expect(fallback.batchIdExists).toBe(false);
    expect(getD1SchemaCapability(db, 'changesetSchema')).toBe(false);

    // Subsequent call skips revision_batches query directly.
    const batchCallsBefore = calls.batch.length;
    const skipped = await store.prefetchWriteContext([], { checkBatchId: asBatchId('batch-skip') });
    expect(skipped.batchIdExists).toBe(false);
    expect(calls.batch[batchCallsBefore]?.some((s) => s.sql.includes('FROM revision_batches'))).toBe(false);

    // Non-changeset error rethrows.
    const { db: errDb } = makeMockD1({
      batch: () => {
        throw new Error('SQLITE_IOERR');
      },
    });
    const errStore = new D1EntityReadStore(errDb, undefined, FIXED_CLOCK);
    await expect(errStore.prefetchWriteContext([], { checkBatchId: asBatchId('b-err') })).rejects.toThrow(
      'SQLITE_IOERR'
    );
  });

  it('covers isMediaUrlLinkedToLiving cache hit, delta, rollback, missing schema cooldown, incomplete backfill, and zero living people', async () => {
    let headRev = 10;
    let mode: 'missing' | 'incomplete' | 'complete' = 'missing';
    let refRows: unknown[] = [];
    let livingRows: unknown[] = [
      { entity_id: 'per-sidney', is_living: 1, birth_edtf: '1995', death_edtf: '' },
    ];
    let deltaRows: unknown[] = [];

    const { db, calls } = makeMockD1({
      first: (sql) => {
        if (sql.includes('MAX(revision_id)')) {
          return { head_revision_id: headRev };
        }
        return null;
      },
      batch: (stmts) => {
        if (mode === 'missing' && stmts.some((s) => s.sql.includes('media_url_references'))) {
          throw makeMissingMediaRefsError();
        }
        return stmts.map((stmt) => {
          if (stmt.sql.includes('MAX(revision_id)')) {
            return { results: [{ head_revision_id: headRev }] };
          }
          if (stmt.sql.includes("WHERE entity_type = 'person' AND deleted_at IS NULL")) {
            return { results: livingRows };
          }
          if (stmt.sql.includes('WITH delta_revs')) {
            return { results: deltaRows };
          }
          if (stmt.sql.includes('media_url_references_meta')) {
            return {
              results: [
                {
                  backfilled_revision_id: mode === 'complete' ? 10 : 0,
                  backfill_complete: mode === 'complete' ? 1 : 0,
                },
              ],
            };
          }
          if (stmt.sql.includes('FROM media_url_references')) {
            return { results: refRows };
          }
          if (stmt.sql.includes("json_extract(data_json, '$.portrait_url')")) {
            return { results: [{ portrait_url: '/media/sidney-legacy.jpg', thumb_url: null }] };
          }
          return { results: [] };
        });
      },
    });

    const store = new D1EntityReadStore(db, undefined, FIXED_CLOCK);

    // Invalid URLs short-circuit without touching D1.
    expect(await store.isMediaUrlLinkedToLiving('')).toBe(false);
    expect(await store.isMediaUrlLinkedToLiving('https://archive.example.com/photo.jpg')).toBe(false);
    expect(await store.isMediaUrlLinkedToLiving('media/')).toBe(false);
    expect(calls.batch).toHaveLength(0);

    // Missing schema triggers cooldown and falls back to legacy scan.
    expect(await store.isMediaUrlLinkedToLiving('/media/sidney-legacy.jpg')).toBe(true);

    // Within cooldown window, media_url_references is skipped completely.
    const batchCountBeforeCooldown = calls.batch.length;
    expect(await store.isMediaUrlLinkedToLiving('/media/other.jpg')).toBe(false);
    const cooldownBatches = calls.batch.slice(batchCountBeforeCooldown);
    expect(cooldownBatches.some((b) => b.some((s) => s.sql.includes('FROM media_url_references')))).toBe(
      false
    );

    // Advance clock past 15s cooldown and test incomplete backfill.
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_000);
    try {
      mode = 'incomplete';
      headRev = 12;
      deltaRows = [
        {
          entity_id: 'per-alex',
          active_entity_id: 'per-alex',
          deleted_at: null,
          is_living: 1,
          birth_edtf: '1998',
          death_edtf: '',
        },
      ];
      expect(await store.isMediaUrlLinkedToLiving('/media/sidney-legacy.jpg')).toBe(true);
      expect(getD1SchemaCapability(db, 'mediaUrlReferencesTable')).toBe(true);
      expect(getD1SchemaCapability(db, 'mediaUrlReferences')).toBeUndefined();

      // Advance clock past cooldown again and simulate rollback + complete backfill.
      dateNowSpy.mockReturnValue(Date.now() + 40_000);
      mode = 'complete';
      headRev = 3;
      refRows = [
        {
          source_kind: 'person_portrait',
          entity_id: 'per-sidney',
          linked_person_id: 'per-sidney',
          linked_event_id: null,
          is_malformed: 0,
          event_data_json: null,
        },
      ];
      expect(await store.isMediaUrlLinkedToLiving('/media/sidney-indexed.jpg')).toBe(true);
      expect(getD1SchemaCapability(db, 'mediaUrlReferences')).toBe(true);

      // Zero living people returns false without blocking media.
      livingRows = [];
      headRev = 1;
      expect(await store.isMediaUrlLinkedToLiving('/media/sidney-indexed.jpg')).toBe(false);
    } finally {
      dateNowSpy.mockRestore();
    }

    // Non-schema error rethrows.
    const { db: boomDb } = makeMockD1({
      batch: () => {
        throw new Error('SQLITE_CORRUPT');
      },
    });
    const boomStore = new D1EntityReadStore(boomDb, undefined, FIXED_CLOCK);
    await expect(boomStore.isMediaUrlLinkedToLiving('/media/a.jpg')).rejects.toThrow('SQLITE_CORRUPT');
  });

  it('covers findMediaUrlsLinkedToLiving with empty/invalid inputs, cooldown, rollback, and providedLivingPersonIds single/multi chunk paths', async () => {
    const livingIds = new Set(['per-sidney']);
    const bigUrlA = `/media/${'a'.repeat(460_000)}.jpg`;
    const bigUrlB = `/media/${'b'.repeat(460_000)}.jpg`;

    // 1. mediaRefsCap = true with single chunk uses .all() directly, multi chunk uses db.batch().
    const { db: capDb, calls: capCalls } = makeMockD1({
      all: () => ({
        results: [
          {
            media_url: '/media/single.jpg',
            source_kind: 'person_portrait',
            entity_id: 'per-sidney',
            linked_person_id: 'per-sidney',
            linked_event_id: null,
            is_malformed: 0,
            event_data_json: null,
          },
        ],
      }),
      batch: (stmts) =>
        stmts.map((_, idx) => ({
          results: [
            {
              media_url: idx === 0 ? bigUrlA : bigUrlB,
              source_kind: 'person_portrait',
              entity_id: 'per-sidney',
              linked_person_id: 'per-sidney',
              linked_event_id: null,
              is_malformed: 0,
              event_data_json: null,
            },
          ],
        })),
    });
    setD1SchemaCapability(capDb, 'mediaUrlReferences', true);
    const capStore = new D1EntityReadStore(capDb, undefined, FIXED_CLOCK);

    expect(await capStore.findMediaUrlsLinkedToLiving([])).toEqual(new Set());
    expect(await capStore.findMediaUrlsLinkedToLiving(['', 'https://archive.example.com/x.jpg'])).toEqual(
      new Set()
    );
    expect(await capStore.findMediaUrlsLinkedToLiving(['/media/single.jpg'], new Set())).toEqual(new Set());

    const singleRes = await capStore.findMediaUrlsLinkedToLiving(
      ['/media/single.jpg', '/media/single.jpg'],
      livingIds
    );
    expect(singleRes).toEqual(new Set(['/media/single.jpg']));
    expect(capCalls.all).toHaveLength(1);
    expect(capCalls.batch).toHaveLength(0);

    const multiRes = await capStore.findMediaUrlsLinkedToLiving([bigUrlA, bigUrlB], livingIds);
    expect(multiRes.has(bigUrlA)).toBe(true);
    expect(multiRes.has(bigUrlB)).toBe(true);
    expect(capCalls.batch).toHaveLength(1);
    expect(capCalls.batch[0]).toHaveLength(2);

    // 2. providedLivingPersonIds when schema missing -> cooldown -> legacy fallback.
    let shouldFail = true;
    let backfillComplete = 0;
    const { db: fbDb, calls: fbCalls } = makeMockD1({
      first: (sql) => (sql.includes('MAX(revision_id)') ? { head_revision_id: 7 } : null),
      batch: (stmts) => {
        if (shouldFail && stmts.some((s) => s.sql.includes('media_url_references'))) {
          throw makeMissingMediaRefsError();
        }
        return stmts.map((s) => {
          if (s.sql.includes('media_url_references_meta')) {
            return { results: [{ backfilled_revision_id: 7, backfill_complete: backfillComplete }] };
          }
          if (s.sql.includes('FROM json_each(?) AS u')) {
            return {
              results: [
                {
                  media_url: '/media/indexed-hit.jpg',
                  source_kind: 'person_portrait',
                  entity_id: 'per-sidney',
                  linked_person_id: 'per-sidney',
                  linked_event_id: null,
                  is_malformed: 0,
                  event_data_json: null,
                },
              ],
            };
          }
          if (s.sql.includes("json_extract(data_json, '$.portrait_url')")) {
            return { results: [{ portrait_url: '/media/legacy-hit.jpg', thumb_url: null }] };
          }
          return { results: [] };
        });
      },
    });
    const fbStore = new D1EntityReadStore(fbDb, undefined, FIXED_CLOCK);

    expect(await fbStore.findMediaUrlsLinkedToLiving(['/media/legacy-hit.jpg'], livingIds)).toEqual(
      new Set(['/media/legacy-hit.jpg'])
    );
    // Cooldown hit bypasses media_url_references.
    const beforeCooldown = fbCalls.batch.length;
    expect(await fbStore.findMediaUrlsLinkedToLiving(['/media/legacy-hit.jpg'], livingIds)).toEqual(
      new Set(['/media/legacy-hit.jpg'])
    );
    expect(
      fbCalls.batch.slice(beforeCooldown).some((b) => b.some((s) => s.sql.includes('media_url_references')))
    ).toBe(false);

    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_000);
    try {
      shouldFail = false;
      backfillComplete = 0;
      expect(await fbStore.findMediaUrlsLinkedToLiving(['/media/legacy-hit.jpg'], livingIds)).toEqual(
        new Set(['/media/legacy-hit.jpg'])
      );
      spy.mockReturnValue(Date.now() + 40_000);
      backfillComplete = 1;
      expect(await fbStore.findMediaUrlsLinkedToLiving(['/media/indexed-hit.jpg'], livingIds)).toEqual(
        new Set(['/media/indexed-hit.jpg'])
      );
      expect(getD1SchemaCapability(fbDb, 'mediaUrlReferences')).toBe(true);
    } finally {
      spy.mockRestore();
    }

    // 3. findMediaUrlsLinkedToLiving without providedLivingPersonIds covers warm delta, missing schema, and rollback.
    let headRev = 10;
    let throwMissing = true;
    const { db: noIdDb } = makeMockD1({
      first: (sql) => (sql.includes('MAX(revision_id)') ? { head_revision_id: headRev } : null),
      batch: (stmts) => {
        if (throwMissing && stmts.some((s) => s.sql.includes('media_url_references'))) {
          throw makeMissingMediaRefsError();
        }
        return stmts.map((s) => {
          if (s.sql.includes('MAX(revision_id)')) {
            return { results: [{ head_revision_id: headRev }] };
          }
          if (s.sql.includes("WHERE entity_type = 'person' AND deleted_at IS NULL")) {
            return {
              results: [{ entity_id: 'per-sidney', is_living: 1, birth_edtf: '1990', death_edtf: '' }],
            };
          }
          if (s.sql.includes('WITH delta_revs')) {
            return {
              results: [
                {
                  entity_id: 'per-zhang',
                  active_entity_id: 'per-zhang',
                  deleted_at: null,
                  is_living: 1,
                  birth_edtf: '1996',
                  death_edtf: '',
                },
              ],
            };
          }
          if (s.sql.includes('media_url_references_meta')) {
            return { results: [{ backfilled_revision_id: 10, backfill_complete: 1 }] };
          }
          if (s.sql.includes('FROM json_each(?) AS u')) {
            return {
              results: [
                {
                  media_url: '/media/delta-hit.jpg',
                  source_kind: 'person_portrait',
                  entity_id: 'per-zhang',
                  linked_person_id: 'per-zhang',
                  linked_event_id: null,
                  is_malformed: 0,
                  event_data_json: null,
                },
              ],
            };
          }
          if (s.sql.includes("json_extract(data_json, '$.portrait_url')")) {
            return { results: [{ portrait_url: '/media/no-id-legacy.jpg', thumb_url: null }] };
          }
          return { results: [] };
        });
      },
    });
    const noIdStore = new D1EntityReadStore(noIdDb, undefined, FIXED_CLOCK);
    expect(await noIdStore.findMediaUrlsLinkedToLiving(['/media/no-id-legacy.jpg'])).toEqual(
      new Set(['/media/no-id-legacy.jpg'])
    );
    const spy2 = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_000);
    try {
      throwMissing = false;
      headRev = 12;
      expect(await noIdStore.findMediaUrlsLinkedToLiving(['/media/delta-hit.jpg'])).toEqual(
        new Set(['/media/delta-hit.jpg'])
      );
      // Rollback forces fresh living load.
      headRev = 2;
      expect(await noIdStore.findMediaUrlsLinkedToLiving(['/media/delta-hit.jpg'])).toEqual(new Set());
    } finally {
      spy2.mockRestore();
    }

    // 4. isMediaUrlLinkedToLivingPerson edge cases (empty ids, invalid url, cap=true, incomplete, missing schema, rethrow).
    expect(await capStore.isMediaUrlLinkedToLivingPerson('/media/single.jpg', new Set())).toBe(false);
    expect(
      await capStore.isMediaUrlLinkedToLivingPerson('https://archive.example.com/bad.jpg', livingIds)
    ).toBe(false);
    expect(await capStore.isMediaUrlLinkedToLivingPerson('/media/single.jpg', livingIds)).toBe(true);

    const { db: errDb } = makeMockD1({
      batch: () => {
        throw new Error('SQLITE_NOMEM');
      },
    });
    const errStore = new D1EntityReadStore(errDb, undefined, FIXED_CLOCK);
    await expect(errStore.findMediaUrlsLinkedToLiving(['/media/a.jpg'], livingIds)).rejects.toThrow(
      'SQLITE_NOMEM'
    );
    await expect(errStore.isMediaUrlLinkedToLivingPerson('/media/a.jpg', livingIds)).rejects.toThrow(
      'SQLITE_NOMEM'
    );
  });

  it('covers loadLivingMediaUrlSetLegacy cache hits, malformed JSON, event-linked media, and person portrait/thumb revisions', async () => {
    let headRev = 42;
    const livingIds = new Set(['per-sidney']);

    const { db, calls } = makeMockD1({
      first: (sql) => (sql.includes('MAX(revision_id)') ? { head_revision_id: headRev } : null),
      batch: (stmts) =>
        stmts.map((stmt) => {
          if (stmt.sql.includes('media_url_references')) {
            throw makeMissingMediaRefsError();
          }
          if (stmt.sql.includes("WHERE entity_type = 'media'")) {
            if (stmt.sql.includes('FROM entities')) {
              return {
                results: [
                  null,
                  { data_json: '{bad json' },
                  {
                    data_json: JSON.stringify({
                      id: 'med-malformed',
                      kind: 'unknown_kind',
                      file: '/media/malformed-blocked.jpg',
                      thumb_file: '/media/malformed-thumb.jpg',
                    }),
                  },
                  {
                    data_json: JSON.stringify({
                      id: 'med-direct-living',
                      kind: 'portrait',
                      person_id: 'per-sidney',
                      file: '/media/direct-living.jpg',
                      caption: 'Sidney Jones portrait',
                    }),
                  },
                  {
                    data_json: JSON.stringify({
                      id: 'med-event-living',
                      kind: 'family_photo',
                      event_id: 'evt-living',
                      file: '/media/event-linked-living.jpg',
                      caption: 'Event with Sidney Jones',
                    }),
                  },
                  {
                    data_json: JSON.stringify({
                      id: 'med-event-deceased',
                      kind: 'family_photo',
                      event_id: 'evt-deceased',
                      file: '/media/event-linked-deceased.jpg',
                      caption: 'Event with deceased relative',
                    }),
                  },
                ],
              };
            }
            return {
              results: [
                null,
                { before_json: '{broken', after_json: JSON.stringify([1, 2, 3]) },
                {
                  before_json: JSON.stringify({
                    id: 'med-rev-living',
                    kind: 'portrait',
                    person_id: 'per-sidney',
                    file: '/media/rev-living-old.jpg',
                    caption: 'Old portrait',
                  }),
                  after_json: null,
                },
              ],
            };
          }
          if (stmt.sql.includes("WHERE entity_type = 'event'")) {
            if (stmt.sql.includes('FROM entities')) {
              return {
                results: [
                  null,
                  {
                    data_json: JSON.stringify({
                      id: 'evt-1',
                      title: 'Gathering',
                      scope: 'family',
                      event_kind: 'point_event',
                      photo_url: '/media/ev-photo-living.jpg',
                      participants: [{ person_id: 'per-sidney', role: 'attendee' }],
                      sources: [{ scan_url: '/sources/ev-scan-living.jpg' }],
                    }),
                  },
                ],
              };
            }
            return {
              results: [
                null,
                {
                  before_json: JSON.stringify({
                    id: 'evt-2',
                    title: 'Old Gathering',
                    scope: 'family',
                    event_kind: 'point_event',
                    source_url: '/sources/ev-rev-source-living.jpg',
                    participants: [{ person_id: 'per-sidney', role: 'attendee' }],
                  }),
                  after_json: '{not json',
                },
              ],
            };
          }
          if (stmt.sql.includes("json_extract(data_json, '$.portrait_url')")) {
            return {
              results: [
                null,
                { portrait_url: '/media/person-portrait.jpg', thumb_url: '/media/person-thumb.jpg' },
              ],
            };
          }
          if (stmt.sql.includes("json_extract(before_json, '$.portrait_url')")) {
            return {
              results: [
                null,
                {
                  before_portrait: '/media/person-before-portrait.jpg',
                  before_thumb: '/media/person-before-thumb.jpg',
                  after_portrait: '/media/person-after-portrait.jpg',
                  after_thumb: '/media/person-after-thumb.jpg',
                },
              ],
            };
          }
          if (stmt.sql.includes('JOIN entities AS e')) {
            return {
              results: [
                makeEntityRow({
                  entity_type: 'event',
                  entity_id: 'evt-living',
                  data: {
                    id: 'evt-living',
                    title: 'Living Event',
                    scope: 'family',
                    event_kind: 'point_event',
                    participants: [{ person_id: 'per-sidney', role: 'subject' }],
                  },
                }),
                makeEntityRow({
                  entity_type: 'event',
                  entity_id: 'evt-deceased',
                  data: {
                    id: 'evt-deceased',
                    title: 'Deceased Event',
                    scope: 'family',
                    event_kind: 'point_event',
                    participants: [{ person_id: 'per-ancestor', role: 'subject' }],
                  },
                }),
              ],
            };
          }
          return { results: [] };
        }),
    });

    const store = new D1EntityReadStore(db, undefined, FIXED_CLOCK);

    const matched = await store.findMediaUrlsLinkedToLiving(
      [
        '/media/malformed-blocked.jpg',
        '/media/malformed-thumb.jpg',
        '/media/direct-living.jpg',
        '/media/event-linked-living.jpg',
        '/media/event-linked-deceased.jpg',
        '/media/rev-living-old.jpg',
        '/media/ev-photo-living.jpg',
        '/sources/ev-scan-living.jpg',
        '/sources/ev-rev-source-living.jpg',
        '/media/person-portrait.jpg',
        '/media/person-thumb.jpg',
        '/media/person-before-portrait.jpg',
        '/media/person-before-thumb.jpg',
        '/media/person-after-portrait.jpg',
        '/media/person-after-thumb.jpg',
      ],
      livingIds
    );

    expect(matched.has('/media/malformed-blocked.jpg')).toBe(true);
    expect(matched.has('/media/malformed-thumb.jpg')).toBe(true);
    expect(matched.has('/media/direct-living.jpg')).toBe(true);
    expect(matched.has('/media/event-linked-living.jpg')).toBe(true);
    expect(matched.has('/media/event-linked-deceased.jpg')).toBe(false);
    expect(matched.has('/media/rev-living-old.jpg')).toBe(true);
    expect(matched.has('/media/ev-photo-living.jpg')).toBe(true);
    expect(matched.has('/sources/ev-scan-living.jpg')).toBe(true);
    expect(matched.has('/sources/ev-rev-source-living.jpg')).toBe(true);
    expect(matched.has('/media/person-portrait.jpg')).toBe(true);
    expect(matched.has('/media/person-thumb.jpg')).toBe(true);
    expect(matched.has('/media/person-before-portrait.jpg')).toBe(true);
    expect(matched.has('/media/person-before-thumb.jpg')).toBe(true);
    expect(matched.has('/media/person-after-portrait.jpg')).toBe(true);
    expect(matched.has('/media/person-after-thumb.jpg')).toBe(true);

    // Second lookup at same headRev hits livingMediaUrlCaches without another entities scan.
    const batchesBeforeCacheHit = calls.batch.length;
    expect(await store.isMediaUrlLinkedToLivingPerson('/media/direct-living.jpg', livingIds)).toBe(true);
    expect(calls.batch).toHaveLength(batchesBeforeCacheHit);

    // Advancing headRev invalidates the legacy cache.
    headRev = 43;
    expect(await store.isMediaUrlLinkedToLivingPerson('/media/direct-living.jpg', livingIds)).toBe(true);
    expect(calls.batch.length).toBeGreaterThan(batchesBeforeCacheHit);
  });

  it('covers listPortraitMediaForPerson across missing schema cooldown, incomplete backfill, indexed cap=true, and non-schema errors', async () => {
    const validPortrait = JSON.stringify({
      id: 'med-p1',
      kind: 'portrait',
      person_id: 'per-sidney',
      file: '/media/p1.jpg',
      caption: 'Sidney Jones portrait',
    });
    const wrongPersonPortrait = JSON.stringify({
      id: 'med-p2',
      kind: 'portrait',
      person_id: 'per-other',
      file: '/media/p2.jpg',
      caption: 'Other portrait',
    });
    const nonPortrait = JSON.stringify({
      id: 'med-p3',
      kind: 'family_photo',
      person_ids: ['per-sidney'],
      file: '/media/p3.jpg',
      caption: 'Group photo',
    });

    let mode: 'missing' | 'incomplete' | 'complete' = 'missing';
    const { db, calls } = makeMockD1({
      batch: (stmts) => {
        if (mode === 'missing' && stmts.some((s) => s.sql.includes('portrait_media_links'))) {
          throw makeMissingPortraitLinksError();
        }
        return stmts.map((s) => {
          if (s.sql.includes('portrait_media_links_meta')) {
            return {
              results: [
                {
                  backfilled_revision_id: mode === 'complete' ? 5 : 0,
                  backfill_complete: mode === 'complete' ? 1 : 0,
                },
              ],
            };
          }
          if (s.sql.includes('FROM portrait_media_links')) {
            return {
              results: [
                null,
                { data_json: '{bad' },
                { data_json: validPortrait },
                { data_json: wrongPersonPortrait },
                { data_json: nonPortrait },
              ],
            };
          }
          return { results: [] };
        });
      },
      all: (sql) => {
        if (sql.includes('FROM portrait_media_links')) {
          return { results: [{ data_json: validPortrait }] };
        }
        return { results: [{ data_json: validPortrait }, { data_json: nonPortrait }] };
      },
    });

    const store = new D1EntityReadStore(db, undefined, FIXED_CLOCK);

    // Missing schema -> cooldown -> legacy query.
    expect((await store.listPortraitMediaForPerson('per-sidney')).map((m) => m.id)).toEqual(['med-p1']);
    expect(calls.all).toHaveLength(1);

    // Cooldown hit skips batch lookup.
    const batchBefore = calls.batch.length;
    expect((await store.listPortraitMediaForPerson('per-sidney')).map((m) => m.id)).toEqual(['med-p1']);
    expect(calls.batch).toHaveLength(batchBefore);

    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_000);
    try {
      mode = 'incomplete';
      expect((await store.listPortraitMediaForPerson('per-sidney')).map((m) => m.id)).toEqual(['med-p1']);
      expect(getD1SchemaCapability(db, 'portraitMediaLinksTable')).toBe(true);
      expect(getD1SchemaCapability(db, 'portraitMediaLinks')).toBeUndefined();

      spy.mockReturnValue(Date.now() + 40_000);
      mode = 'complete';
      expect((await store.listPortraitMediaForPerson('per-sidney')).map((m) => m.id)).toEqual(['med-p1']);
      expect(getD1SchemaCapability(db, 'portraitMediaLinks')).toBe(true);

      // Once capability is true, uses direct .all() against portrait_media_links.
      const batchCountAtCap = calls.batch.length;
      expect((await store.listPortraitMediaForPerson('per-sidney')).map((m) => m.id)).toEqual(['med-p1']);
      expect(calls.batch).toHaveLength(batchCountAtCap);
    } finally {
      spy.mockRestore();
    }

    const { db: boomDb } = makeMockD1({
      batch: () => {
        throw new Error('SQLITE_ABORT');
      },
    });
    await expect(new D1EntityReadStore(boomDb).listPortraitMediaForPerson('per-sidney')).rejects.toThrow(
      'SQLITE_ABORT'
    );
  });

  it('covers listLinkedNarrativesForPerson, loadActiveEntitiesByTypes, getActiveEntityCounts, and loadActiveSnapshot', async () => {
    const { db } = makeMockD1({
      first: (sql) => (sql.includes('MAX(revision_id)') ? { head_revision_id: 21 } : null),
      all: (sql) => {
        if (sql.includes("WHERE entity_type = 'narrative'")) {
          return {
            results: [
              {
                entity_id: 'nar-1',
                slug: 'sidney-story',
                current_revision_id: 8,
                has_primary_source: 1,
                deleted_at: null,
                updated_at: '2026-12-25T00:00:00Z',
                subject_person_id: 'per-sidney',
                person_ids_json: JSON.stringify(['per-sidney', 'per-alex']),
                event_ids_json: '{bad json',
                living_redacted: 1,
              },
            ],
          };
        }
        return { results: [] };
      },
      batch: (stmts) =>
        stmts.map((s) => {
          if (s.sql.includes('MAX(revision_id)')) {
            return { results: [{ head_revision_id: 21 }] };
          }
          if (s.sql.includes('GROUP BY entity_type')) {
            return {
              results: [
                { entity_type: 'person', count: 5 },
                { entity_type: 'event', count: 12.9 },
                { entity_type: 'place', count: -3 },
                { entity_type: 'source', count: 7 },
                { entity_type: 'media', count: 4 },
                { entity_type: 'narrative', count: 2 },
              ],
            };
          }
          if (s.sql.includes('FROM kinship_edges')) {
            return {
              results: [
                {
                  edge_id: 'k-z',
                  from_person_id: 'per-sidney',
                  to_person_id: 'per-alex',
                  relation: 'parent',
                  family_xref: null,
                  current_revision_id: 3,
                  deleted_at: null,
                  updated_at: '2026-12-25T00:00:00Z',
                },
                {
                  edge_id: 'k-a',
                  from_person_id: 'per-zhang',
                  to_person_id: 'per-sidney',
                  relation: 'spouse',
                  family_xref: 'F1',
                  current_revision_id: 4,
                  deleted_at: null,
                  updated_at: '2026-12-25T00:00:00Z',
                },
              ],
            };
          }
          if (s.sql.includes('FROM entities')) {
            return {
              results: [
                makeEntityRow({ entity_type: 'person', entity_id: 'per-sidney', slug: 'sidney-jones' }),
              ],
            };
          }
          return { results: [] };
        }),
    });

    const store = new D1EntityReadStore(db, undefined, FIXED_CLOCK);

    const narratives = await store.listLinkedNarrativesForPerson('per-sidney');
    expect(narratives).toHaveLength(1);
    expect(narratives[0]?.living_redacted).toBe(true);
    expect(narratives[0]?.person_ids).toEqual(['per-sidney', 'per-alex']);
    expect(narratives[0]?.event_ids).toEqual([]);

    expect(await store.loadActiveEntitiesByTypes([])).toEqual({
      head_revision_id: asRevisionId(21),
      entities: [],
    });
    const byTypes = await store.loadActiveEntitiesByTypes(['person', 'person']);
    expect(byTypes.head_revision_id).toBe(21);
    expect(byTypes.entities).toHaveLength(1);

    const counts = await store.getActiveEntityCounts();
    expect(counts).toEqual({
      head_revision_id: asRevisionId(21),
      person: 5,
      event: 12,
      place: 0,
      source: 7,
      media: 4,
      narrative: 2,
    });

    const activeEdges = await store.loadActiveKinshipEdges();
    expect(activeEdges).toEqual({
      head_revision_id: asRevisionId(21),
      edges: [
        { from: 'per-sidney', to: 'per-alex', relation: 'parent' },
        { from: 'per-zhang', to: 'per-sidney', relation: 'spouse' },
      ],
    });

    const snapshot = await store.loadActiveSnapshot();
    expect(snapshot.head_revision_id).toBe(21);
    expect(snapshot.entities.map((e) => e.entity_id)).toEqual(['per-sidney']);
    expect(snapshot.kinship.map((k) => k.edge_id)).toEqual(['k-a', 'k-z']);

    // Empty head row defaults to 0.
    const { db: emptyDb } = makeMockD1({ batch: (stmts) => stmts.map(() => ({ results: [] })) });
    const emptyStore = new D1EntityReadStore(emptyDb, undefined, FIXED_CLOCK);
    expect((await emptyStore.getActiveEntityCounts()).head_revision_id).toBe(0);
    expect((await emptyStore.loadActiveKinshipEdges()).head_revision_id).toBe(0);
    expect((await emptyStore.loadActiveSnapshot()).head_revision_id).toBe(0);
    expect((await emptyStore.loadActiveEntitiesByTypes(['place'])).head_revision_id).toBe(0);
  });

  it('covers listRevisions filters (including change_kind/from/to) and missing changeset + steward_reviews fallbacks', async () => {
    const missingChangesetErr = new Error('D1_ERROR', { cause: new Error('no such column: change_kind') });
    const missingReviewsErr = new Error('D1_ERROR', { cause: new Error('no such table: steward_reviews') });
    let failChangeset = false;
    let failReviews = false;

    const { db, calls } = makeMockD1({
      all: (sql) => {
        if (failChangeset && sql.includes('change_kind')) {
          throw missingChangesetErr;
        }
        if (failReviews && sql.includes('steward_reviews')) {
          throw missingReviewsErr;
        }
        return { results: [makeRevisionRow()] };
      },
    });

    const store = new D1EntityReadStore(db, undefined, FIXED_CLOCK);

    const filtered = await store.listRevisions({
      entity_type: 'person',
      entity_id: 'per-sidney',
      batch_id: asBatchId('batch-1'),
      author_type: 'human',
      change_kind: 'story',
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-31T00:00:00Z',
      cursor: asRevisionId(20),
      limit: 500,
    });
    expect(filtered.items).toHaveLength(1);
    const lastCall = calls.all.at(-1);
    expect(lastCall?.sql).toContain('change_kind = ? AND change_kind IS NOT NULL');
    expect(lastCall?.sql).toContain('created_at >= ?');
    expect(lastCall?.sql).toContain('created_at <= ?');
    expect(lastCall?.sql).toContain('revision_id < ?');
    expect(lastCall?.args.at(-1)).toBe(201);

    // Missing changeset schema on change_kind query returns empty page and caches capability false.
    const { db: legacyDb, calls: legacyCalls } = makeMockD1({
      all: (sql) => {
        if (sql.includes('change_kind')) {
          throw missingChangesetErr;
        }
        if (sql.includes('steward_reviews')) {
          throw missingReviewsErr;
        }
        return { results: [makeRevisionRow({ change_kind: undefined, include_in_digest: undefined })] };
      },
    });
    const legacyStore = new D1EntityReadStore(legacyDb, undefined, FIXED_CLOCK);
    const emptyRes = await legacyStore.listRevisions({ change_kind: 'story' });
    expect(emptyRes).toEqual({ items: [], next_cursor: null });
    expect(getD1SchemaCapability(legacyDb, 'changesetSchema')).toBe(false);

    // Subsequent change_kind query short-circuits without hitting D1.
    const allCountBefore = legacyCalls.all.length;
    expect(await legacyStore.listRevisions({ change_kind: 'research' })).toEqual({
      items: [],
      next_cursor: null,
    });
    expect(legacyCalls.all).toHaveLength(allCountBefore);

    // Non-change_kind query falls back to base legacy SELECT without steward_reviews or change_kind.
    const fallbackRes = await legacyStore.listRevisions({});
    expect(fallbackRes.items).toHaveLength(1);
    expect(getD1SchemaCapability(legacyDb, 'stewardReviews')).toBe(false);
    expect(legacyCalls.all.at(-1)?.sql).not.toContain('steward_reviews');
    expect(legacyCalls.all.at(-1)?.sql).not.toContain('change_kind');

    failChangeset = false;
    failReviews = false;
  });

  it('covers listRevisionBatchesByIds, updateRevisionBatchDigestMetadata, upsertStandaloneRevisionDigestOverride, and markBatchReverted', async () => {
    let throwMissingChangeset = false;
    let existingBatch: Record<string, unknown> | null = makeBatchRow({ batch_group_id: 'grp-1' });
    let existingOverride: Record<string, unknown> | null = null;
    let existingRev: Record<string, unknown> | null = makeRevisionRow({ revision_id: 77, batch_id: null });
    let failInsert = false;

    const { db, calls } = makeMockD1({
      batch: (stmts) => {
        if (throwMissingChangeset) {
          throw makeMissingChangesetError();
        }
        return stmts.map(() => ({ results: [makeBatchRow()] }));
      },
      first: (sql, args) => {
        if (throwMissingChangeset && sql.includes('revision_batches')) {
          throw makeMissingChangesetError();
        }
        if (sql.includes('FROM revision_batches')) {
          const id = args[0];
          if (id === 'rev_77') {
            return existingOverride;
          }
          return existingBatch;
        }
        if (sql.includes('FROM revisions')) {
          return existingRev;
        }
        return null;
      },
      run: (sql) => {
        if ((throwMissingChangeset || failInsert) && sql.includes('revision_batches')) {
          throw makeMissingChangesetError();
        }
        return { meta: { changes: 1 } };
      },
    });

    const store = new D1EntityReadStore(db, undefined, FIXED_CLOCK);

    // listRevisionBatchesByIds
    expect(await store.listRevisionBatchesByIds([])).toEqual(new Map());
    expect(await store.listRevisionBatchesByIds(['   '])).toEqual(new Map());
    const batches = await store.listRevisionBatchesByIds(['batch-1', 'batch-1']);
    expect(batches.get('batch-1')?.title).toBe('Initial research batch');

    // updateRevisionBatchDigestMetadata with non-null batch_group_id
    const groupedUpdate = await store.updateRevisionBatchDigestMetadata(
      asBatchId('batch-1'),
      { change_kind: 'story', title: 'Updated grouped title', include_in_digest: false },
      'steward@example.org',
      '2026-12-25T01:00:00Z'
    );
    expect(groupedUpdate?.title).toBe('Updated grouped title');
    expect(groupedUpdate?.include_in_digest).toBe(false);
    expect(calls.run.at(-1)?.sql).toContain('WHERE batch_group_id = ?');

    // updateRevisionBatchDigestMetadata with null batch_group_id
    existingBatch = makeBatchRow({ batch_group_id: null });
    const singleUpdate = await store.updateRevisionBatchDigestMetadata(
      asBatchId('batch-1'),
      { title: 'Updated single title' },
      'alex@example.com',
      '2026-12-25T02:00:00Z'
    );
    expect(singleUpdate?.title).toBe('Updated single title');
    expect(calls.run.at(-1)?.sql).toContain('WHERE batch_id = ?');

    // Missing batch returns null.
    existingBatch = null;
    expect(
      await store.updateRevisionBatchDigestMetadata(
        asBatchId('batch-missing'),
        { title: 'No-op' },
        'alex@example.com',
        '2026-12-25T02:00:00Z'
      )
    ).toBeNull();

    // upsertStandaloneRevisionDigestOverride create + update + missing revision.
    const createdOverride = await store.upsertStandaloneRevisionDigestOverride(
      asRevisionId(77),
      { change_kind: 'addition', title: 'Standalone override', include_in_digest: true },
      'steward@example.org',
      '2026-12-25T03:00:00Z'
    );
    expect(createdOverride?.batch_id).toBe('rev_77');
    expect(createdOverride?.title).toBe('Standalone override');

    existingOverride = makeBatchRow({
      batch_id: 'rev_77',
      change_kind: 'addition',
      title: 'Standalone override',
    });
    const mergedOverride = await store.upsertStandaloneRevisionDigestOverride(
      asRevisionId(77),
      { include_in_digest: false },
      'alex@example.com',
      '2026-12-25T04:00:00Z'
    );
    expect(mergedOverride?.include_in_digest).toBe(false);

    existingRev = null;
    expect(
      await store.upsertStandaloneRevisionDigestOverride(
        asRevisionId(999),
        { title: 'Missing rev' },
        'alex@example.com',
        '2026-12-25T04:00:00Z'
      )
    ).toBeNull();

    // markBatchReverted
    await store.markBatchReverted(asBatchId('batch-1'), '2026-12-25T05:00:00Z');
    expect(calls.run.at(-1)?.sql).toContain('SET reverted_at = ?');

    // Missing changeset schema across INSERT, SELECT, batch, and markBatchReverted.
    existingRev = makeRevisionRow({ revision_id: 77, batch_id: null });
    failInsert = true;
    expect(
      await store.upsertStandaloneRevisionDigestOverride(
        asRevisionId(77),
        { title: 'Insert fails' },
        'alex@example.com',
        '2026-12-25T05:00:00Z'
      )
    ).toBeNull();
    expect(getD1SchemaCapability(db, 'changesetSchema')).toBe(false);

    // Cached changesetSchema=false short-circuits all four methods.
    expect(await store.listRevisionBatchesByIds(['batch-1'])).toEqual(new Map());
    expect(
      await store.updateRevisionBatchDigestMetadata(
        asBatchId('batch-1'),
        { title: 'Skip' },
        'alex@example.com',
        '2026-12-25T05:00:00Z'
      )
    ).toBeNull();
    expect(
      await store.upsertStandaloneRevisionDigestOverride(
        asRevisionId(77),
        { title: 'Skip' },
        'alex@example.com',
        '2026-12-25T05:00:00Z'
      )
    ).toBeNull();
    await store.markBatchReverted(asBatchId('batch-1'), '2026-12-25T05:00:00Z');

    // Fresh DBs where SELECT throws missing changeset error set capability=false.
    const { db: missSelectDb } = makeMockD1({
      batch: () => {
        throw makeMissingChangesetError();
      },
      first: (sql) => {
        if (sql.includes('FROM revision_batches')) {
          throw makeMissingChangesetError();
        }
        return makeRevisionRow({ revision_id: 77, batch_id: null });
      },
      run: () => {
        throw makeMissingChangesetError();
      },
    });
    const missStore = new D1EntityReadStore(missSelectDb, undefined, FIXED_CLOCK);
    expect(await missStore.listRevisionBatchesByIds(['b1'])).toEqual(new Map());
    expect(
      await new D1EntityReadStore(
        makeMockD1({
          first: () => {
            throw makeMissingChangesetError();
          },
        }).db
      ).updateRevisionBatchDigestMetadata(
        asBatchId('b1'),
        { title: 'x' },
        'alex@example.com',
        '2026-12-25T00:00:00Z'
      )
    ).toBeNull();
    expect(
      await new D1EntityReadStore(
        makeMockD1({
          first: (sql) => {
            if (sql.includes('FROM revision_batches')) {
              throw makeMissingChangesetError();
            }
            return makeRevisionRow({ revision_id: 77, batch_id: null });
          },
        }).db
      ).upsertStandaloneRevisionDigestOverride(
        asRevisionId(77),
        { title: 'x' },
        'alex@example.com',
        '2026-12-25T00:00:00Z'
      )
    ).toBeNull();
    await expect(
      new D1EntityReadStore(
        makeMockD1({
          run: () => {
            throw makeMissingChangesetError();
          },
        }).db
      ).markBatchReverted(asBatchId('b1'), '2026-12-25T00:00:00Z')
    ).resolves.toBeUndefined();

    // Non-changeset errors rethrow.
    const { db: errDb } = makeMockD1({
      batch: () => {
        throw new Error('SQLITE_READONLY');
      },
      first: (sql) => {
        if (sql.includes('FROM revisions')) {
          return makeRevisionRow({ revision_id: 77, batch_id: null });
        }
        throw new Error('SQLITE_READONLY');
      },
      run: () => {
        throw new Error('SQLITE_READONLY');
      },
    });
    const errStore = new D1EntityReadStore(errDb, undefined, FIXED_CLOCK);
    await expect(errStore.listRevisionBatchesByIds(['b1'])).rejects.toThrow('SQLITE_READONLY');
    await expect(
      errStore.updateRevisionBatchDigestMetadata(
        asBatchId('b1'),
        { title: 'x' },
        'alex@example.com',
        '2026-12-25T00:00:00Z'
      )
    ).rejects.toThrow('SQLITE_READONLY');
    await expect(
      errStore.upsertStandaloneRevisionDigestOverride(
        asRevisionId(77),
        { title: 'x' },
        'alex@example.com',
        '2026-12-25T00:00:00Z'
      )
    ).rejects.toThrow('SQLITE_READONLY');
    await expect(errStore.markBatchReverted(asBatchId('b1'), '2026-12-25T00:00:00Z')).rejects.toThrow(
      'SQLITE_READONLY'
    );

    // Ensure unused-looking helper import is verified cleanly.
    expect(entityLookupCompositeKey('person', 'per-sidney')).toBe('person:per-sidney');
    throwMissingChangeset = false;
  });

  it('caches active kinship edges per D1Database across per-request repository wrappers and invalidates on kinship mutations or head_revision_id changes', async () => {
    let headRev = 30;
    let edgeRows = [
      { from_person_id: 'per-sidney', to_person_id: 'per-alex', relation: 'parent' },
      { from_person_id: 'per-zhang', to_person_id: 'per-sidney', relation: 'spouse' },
    ];
    let kinshipBatchCount = 0;
    const kinshipStatements: RecordedStatement[] = [];

    const { db } = makeMockD1({
      first: (sql) => {
        if (sql.includes('MAX(revision_id)')) {
          return { head_revision_id: headRev };
        }
        return null;
      },
      batch: (stmts) =>
        stmts.map((stmt) => {
          if (stmt.sql.includes('FROM kinship_edges')) {
            kinshipBatchCount += 1;
            kinshipStatements.push(stmt);
            return { results: edgeRows };
          }
          if (stmt.sql.includes('MAX(revision_id)')) {
            return { results: [{ head_revision_id: headRev }] };
          }
          return { results: [] };
        }),
    });

    const repo1 = createD1ArchiveRepository(db, { clock: FIXED_CLOCK });
    const repo2 = createD1ArchiveRepository(db, { clock: FIXED_CLOCK });
    expect(repo1).not.toBe(repo2);
    expect(repo1.getCacheIdentity?.()).toBe(db);
    expect(repo2.getCacheIdentity?.()).toBe(db);

    // Cold load on repo1 queries kinship_edges once and populates WeakMap<D1Database, ...> cache.
    const first = await repo1.loadActiveKinshipEdges?.();
    expect(first).toEqual({
      head_revision_id: asRevisionId(30),
      edges: [
        { from: 'per-sidney', to: 'per-alex', relation: 'parent' },
        { from: 'per-zhang', to: 'per-sidney', relation: 'spouse' },
      ],
    });
    expect(kinshipBatchCount).toBe(1);
    expect(kinshipStatements[0]?.sql).toContain(`LIMIT ${MAX_KINSHIP_OG_EDGES + 1}`);
    expect(kinshipStatements[0]?.args).toEqual([]);

    // Fresh per-request wrapper repo2 hits the D1Database WeakMap cache with 0 kinship_edges queries.
    const second = await repo2.loadActiveKinshipEdges?.();
    expect(second).toEqual(first);
    expect(kinshipBatchCount).toBe(1);

    // Non-kinship notifyCommittedMutations advances cached headRevisionId without invalidating.
    const store = new D1EntityReadStore(db, undefined, FIXED_CLOCK);
    headRev = 31;
    store.notifyCommittedMutations(
      [
        {
          entity_type: 'person',
          entity_id: 'per-sidney',
          slug: 'sidney',
          action: 'update',
          expected_parent_revision_id: asRevisionId(30),
          summary: 'update bio',
          has_primary_source: true,
          before_json: {},
          after_json: {},
        },
      ],
      asRevisionId(31)
    );
    const afterPersonEdit = await createD1ArchiveRepository(db, {
      clock: FIXED_CLOCK,
    }).loadActiveKinshipEdges?.();
    expect(afterPersonEdit?.head_revision_id).toBe(31);
    expect(afterPersonEdit?.edges).toHaveLength(2);
    expect(kinshipBatchCount).toBe(1);

    // Kinship mutation via notifyCommittedMutations invalidates immediately.
    headRev = 32;
    edgeRows = [{ from_person_id: 'per-sidney', to_person_id: 'per-alex', relation: 'parent' }];
    store.notifyCommittedMutations(
      [
        {
          entity_type: 'kinship_edge',
          entity_id: 'edge-1',
          slug: null,
          action: 'delete',
          expected_parent_revision_id: asRevisionId(31),
          summary: 'delete edge',
          has_primary_source: true,
          before_json: {},
          after_json: null,
          soft_delete: true,
        },
      ],
      asRevisionId(32)
    );
    const afterKinshipDelete = await createD1ArchiveRepository(db, {
      clock: FIXED_CLOCK,
    }).loadActiveKinshipEdges?.();
    expect(afterKinshipDelete).toEqual({
      head_revision_id: asRevisionId(32),
      edges: [{ from: 'per-sidney', to: 'per-alex', relation: 'parent' }],
    });
    expect(kinshipBatchCount).toBe(2);

    // External/other-isolate head_revision_id advance invalidates cache on next read.
    headRev = 40;
    edgeRows = [];
    const afterExternalAdvance = await createD1ArchiveRepository(db, {
      clock: FIXED_CLOCK,
    }).loadActiveKinshipEdges?.();
    expect(afterExternalAdvance).toEqual({
      head_revision_id: asRevisionId(40),
      edges: [],
    });
    expect(kinshipBatchCount).toBe(3);
  });
});
