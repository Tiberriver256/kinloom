import { asBatchId, asRevisionId } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import { D1EntityReadStore } from './entityReadStore.js';

interface MockD1Handlers {
  readonly first?: (sql: string, args: unknown[]) => unknown;
  readonly all?: (sql: string, args: unknown[]) => { results: unknown[] };
  readonly run?: (sql: string, args: unknown[]) => { meta?: { changes?: number } };
  readonly batch?: (stmts: Array<{ sql: string; args: unknown[] }>) => Array<{ results: unknown[] }>;
}

function makeMockD1(handlers: MockD1Handlers): D1Database {
  const prepare = (sql: string): D1PreparedStatement => {
    let boundArgs: unknown[] = [];
    const stmt = {
      _sql: sql,
      _args: boundArgs,
      bind: (...args: unknown[]) => {
        boundArgs = args;
        stmt._args = args;
        return stmt;
      },
      first: async () => (handlers.first ? handlers.first(sql, boundArgs) : null),
      all: async () => (handlers.all ? handlers.all(sql, boundArgs) : { results: [] }),
      run: async () => (handlers.run ? handlers.run(sql, boundArgs) : { meta: { changes: 0 } }),
    };
    return stmt as unknown as D1PreparedStatement;
  };

  return {
    prepare,
    batch: async (stmts: readonly D1PreparedStatement[]) => {
      const unpacked = stmts.map((s) => {
        const anyStmt = s as unknown as { _sql: string; _args: unknown[] };
        return { sql: anyStmt._sql, args: anyStmt._args };
      });
      return handlers.batch ? handlers.batch(unpacked) : unpacked.map(() => ({ results: [] }));
    },
  } as unknown as D1Database;
}

const SAMPLE_REV_ROW = {
  revision_id: 5,
  batch_id: 'b-1',
  entity_type: 'person',
  entity_id: 'p1',
  parent_revision_id: 4,
  action: 'update',
  reverted_revision_id: null,
  author_id: 'u1',
  author_name: 'Micah',
  author_type: 'human',
  summary: 'Updated bio',
  has_primary_source: 1,
  before_json: '{}',
  after_json: '{}',
  created_at: '2026-11-28T00:00:00Z',
};

describe('D1EntityReadStore behavioral branch coverage', () => {
  it('handles living-person cache warm hits, incremental deltas, notifyCommittedMutations, and cache reset on rollback', async () => {
    let headRev = 10;
    const db = makeMockD1({
      first: (sql) => {
        if (sql.includes('MAX(revision_id)')) {
          return { head_revision_id: headRev };
        }
        if (sql.includes('FROM kinship_edges')) {
          return {
            edge_id: 'k1',
            from_person_id: 'p1',
            to_person_id: 'p2',
            relation: 'parent',
            family_xref: null,
            current_revision_id: 2,
            deleted_at: null,
            updated_at: '2026-11-28T00:00:00Z',
          };
        }
        return null;
      },
      all: (sql) => {
        if (sql.includes('LEFT JOIN entities')) {
          return {
            results: [
              {
                entity_id: 'p-deleted',
                active_entity_id: null,
                deleted_at: null,
                is_living: 0,
                birth_edtf: '',
                death_edtf: '',
              },
              {
                entity_id: 'p-living-new',
                active_entity_id: 'p-living-new',
                deleted_at: null,
                is_living: 1,
                birth_edtf: '1995',
                death_edtf: '',
              },
              {
                entity_id: 'p-deceased-now',
                active_entity_id: 'p-deceased-now',
                deleted_at: null,
                is_living: 0,
                birth_edtf: '1850',
                death_edtf: '1920',
              },
            ],
          };
        }
        return { results: [] };
      },
      batch: (stmts) =>
        stmts.map((s) => {
          if (s.sql.includes('MAX(revision_id)')) {
            return { results: [{ head_revision_id: headRev }] };
          }
          if (s.sql.includes("WHERE entity_type = 'person' AND deleted_at IS NULL")) {
            return {
              results: [
                { entity_id: 'p-init-living', is_living: 1, birth_edtf: '1990', death_edtf: '' },
                { entity_id: 'p-deceased-now', is_living: 1, birth_edtf: '1985', death_edtf: '' },
              ],
            };
          }
          if (s.sql.includes('LEFT JOIN entities')) {
            return {
              results: [
                {
                  entity_id: 'p-init-living',
                  active_entity_id: 'p-init-living',
                  deleted_at: '2026-11-28T00:00:00Z',
                  is_living: 1,
                  birth_edtf: '1990',
                  death_edtf: '',
                },
              ],
            };
          }
          return { results: [] };
        }),
    });

    const clock = {
      now: () => new Date('2026-11-28T00:00:00Z'),
      nowIso: () => '2026-11-28T00:00:00Z',
      currentYear: () => 2026,
    };
    const store = new D1EntityReadStore(db, undefined, clock);

    // Cold getLivingPersonIds populates cache at headRev=10
    const cold = await store.getLivingPersonIds();
    expect(cold.has('p-init-living')).toBe(true);

    // Warm hit at same headRev=10
    const warm = await store.getLivingPersonIds();
    expect(warm.has('p-init-living')).toBe(true);

    // notifyCommittedMutations advances cache to headRev=12
    store.notifyCommittedMutations(
      [
        {
          entity_type: 'event',
          entity_id: 'e1',
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'ev',
          has_primary_source: true,
          before_json: null,
          after_json: {},
        },
        {
          entity_type: 'person',
          entity_id: 'p-notified',
          slug: 'p-notified',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'person',
          has_primary_source: true,
          before_json: null,
          after_json: { is_living: true, birth_edtf: '2000', death_edtf: '' },
        },
      ],
      asRevisionId(12)
    );

    // Incremental delta when headRev advances to 15
    headRev = 15;
    const incremental = await store.getLivingPersonIds();
    expect(incremental.has('p-living-new')).toBe(true);
    expect(incremental.has('p-deceased-now')).toBe(false);

    // Warm prefetchWriteContext with kinship_edge + entity lookup
    const prefetched = await store.prefetchWriteContext([
      { entityType: 'person', entityId: 'p1' },
      { entityType: 'person', entityId: 'p1' }, // dedup
      { entityType: 'kinship_edge', entityId: 'k1' },
    ]);
    expect(prefetched.headRevisionId).toBe(15);

    // Rollback (headRev < cached.headRevisionId) resets cache
    headRev = 2;
    const rolledBack = await store.prefetchWriteContext([]);
    expect(rolledBack.headRevisionId).toBe(2);

    // getEntity for kinship_edge and missing entity
    expect(await store.getEntity('kinship_edge', 'k1')).not.toBeNull();
    expect(await store.getEntity('person', 'missing')).toBeNull();
    expect(await store.getEntitiesBatch([])).toEqual(new Map());
    expect(await store.getEntitiesBySlugsBatch([])).toEqual(new Map());
  });

  it('falls back when steward_reviews table is missing across listRevisions, getRevisionById, and getRevisionsByBatch, and supports steward review CRUD', async () => {
    const missingTableErr = new Error('D1_ERROR', { cause: new Error('no such table: steward_reviews') });

    const db = makeMockD1({
      all: (sql) => {
        if (sql.includes('steward_reviews')) {
          throw missingTableErr;
        }
        return { results: [SAMPLE_REV_ROW, { ...SAMPLE_REV_ROW, revision_id: 4 }] };
      },
      first: (sql) => {
        if (sql.includes('steward_reviews')) {
          throw missingTableErr;
        }
        return SAMPLE_REV_ROW;
      },
      run: () => ({ meta: { changes: 1 } }),
    });

    const store = new D1EntityReadStore(db);
    const listed = await store.listRevisions({
      entity_type: 'person',
      entity_id: 'p1',
      batch_id: asBatchId('b-1'),
      author_type: 'human',
      cursor: asRevisionId(10),
      limit: 1,
    });
    expect(listed.items).toHaveLength(1);
    expect(listed.next_cursor).toBe(5);

    const rev = await store.getRevisionById(asRevisionId(5));
    expect(rev?.revision_id).toBe(5);

    const byBatch = await store.getRevisionsByBatch(asBatchId('b-1'));
    expect(byBatch).toHaveLength(2);

    const stamp = await store.upsertStewardReview({
      target_kind: 'revision',
      target_id: '5',
      reviewer_id: 'u1',
      reviewer_name: 'Micah',
      note: 'Verified',
      reviewed_at: '2026-11-28T00:00:00Z',
    });
    expect(stamp.target_id).toBe('5');
    expect(await store.deleteStewardReview('revision', '5')).toBe(true);

    // Non-missing-table error rethrows
    const boomDb = makeMockD1({
      all: () => {
        throw new Error('SQLITE_BUSY');
      },
      first: () => {
        throw new Error('SQLITE_BUSY');
      },
    });
    const boomStore = new D1EntityReadStore(boomDb);
    await expect(boomStore.listRevisions({})).rejects.toThrow(/SQLITE_BUSY/);
    await expect(boomStore.getRevisionById(asRevisionId(1))).rejects.toThrow(/SQLITE_BUSY/);
    await expect(boomStore.getRevisionsByBatch(asBatchId('b-1'))).rejects.toThrow(/SQLITE_BUSY/);
    expect(vi.fn()).toBeDefined();
  });
});
