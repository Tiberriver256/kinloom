import { type AtomicMutationOp, asRevisionId } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import {
  collectFinalMutationOps,
  isSoftDeleteMutationOp,
  loadIndexMetaRow,
  markIndexBackfillCapabilities,
  normalizeBackfillOptions,
  parseIndexMetaRow,
  runEntityIndexBackfill,
} from './indexBackfillHelpers.js';
import { getD1SchemaCapability } from './schemaCapabilities.js';

interface RecordedCall {
  readonly sql: string;
  readonly binds: readonly unknown[];
}

function makeFakeDb(handlers: {
  readonly first?: (sql: string, binds: readonly unknown[]) => Promise<unknown>;
  readonly all?: (sql: string, binds: readonly unknown[]) => Promise<unknown[]>;
  readonly run?: (sql: string, binds: readonly unknown[]) => Promise<void>;
  readonly batch?: (calls: readonly RecordedCall[]) => Promise<void>;
}): { db: D1Database; batchCalls: RecordedCall[][]; runCalls: RecordedCall[] } {
  const batchCalls: RecordedCall[][] = [];
  const runCalls: RecordedCall[] = [];
  const stmtMeta = new WeakMap<D1PreparedStatement, RecordedCall>();

  const makeStatement = (sql: string, binds: readonly unknown[] = []): D1PreparedStatement => {
    const stmt: D1PreparedStatement = {
      bind: (...values: unknown[]) => makeStatement(sql, values),
      first: async <T = unknown>() => (handlers.first ? ((await handlers.first(sql, binds)) as T) : null),
      all: async <T = unknown>() => ({
        success: true,
        results: handlers.all ? ((await handlers.all(sql, binds)) as T[]) : [],
        meta: {},
      }),
      run: async () => {
        runCalls.push({ sql, binds });
        if (handlers.run) {
          await handlers.run(sql, binds);
        }
        return { success: true, results: [], meta: { changes: 0 } };
      },
    };
    stmtMeta.set(stmt, { sql, binds });
    return stmt;
  };

  const db: D1Database = {
    prepare: (sql: string) => makeStatement(sql),
    batch: async (statements) => {
      const recorded = statements.map((stmt) => stmtMeta.get(stmt) ?? { sql: 'unknown', binds: [] });
      batchCalls.push(recorded);
      if (handlers.batch) {
        await handlers.batch(recorded);
      }
      return statements.map(() => ({ success: true, results: [], meta: { changes: 0 } }));
    },
    exec: async () => ({ count: 0, duration: 0 }),
  };

  return { db, batchCalls, runCalls };
}

function makeOp(overrides: Partial<AtomicMutationOp> = {}): AtomicMutationOp {
  return {
    entity_type: 'media',
    entity_id: 'med_1',
    action: 'update',
    expected_parent_revision_id: asRevisionId(1),
    summary: 'Update entity',
    has_primary_source: true,
    before_json: null,
    after_json: { id: 'med_1' },
    ...overrides,
  };
}

describe('d1 indexBackfillHelpers', () => {
  it('clamps batchSize and maxBatches and defaults nowIso in normalizeBackfillOptions', () => {
    const defaults = normalizeBackfillOptions();
    expect(defaults.batchSize).toBe(200);
    expect(defaults.maxBatches).toBe(Number.POSITIVE_INFINITY);
    expect(Number.isNaN(Date.parse(defaults.nowIso))).toBe(false);

    expect(
      normalizeBackfillOptions({
        batchSize: 0,
        maxBatches: 0,
        nowIso: '2026-12-10T00:00:00.000Z',
      })
    ).toEqual({
      batchSize: 1,
      maxBatches: 1,
      nowIso: '2026-12-10T00:00:00.000Z',
    });

    expect(
      normalizeBackfillOptions({
        batchSize: 5000.9,
        maxBatches: 3.8,
        nowIso: '2026-12-10T00:00:00.000Z',
      })
    ).toEqual({
      batchSize: 1000,
      maxBatches: 3,
      nowIso: '2026-12-10T00:00:00.000Z',
    });

    expect(
      normalizeBackfillOptions({
        batchSize: Number.NaN,
        maxBatches: Number.POSITIVE_INFINITY,
        nowIso: '2026-12-10T00:00:00.000Z',
      })
    ).toEqual({
      batchSize: 200,
      maxBatches: 1,
      nowIso: '2026-12-10T00:00:00.000Z',
    });
  });

  it('decodes single-cursor and composite-cursor meta rows consistently', () => {
    expect(parseIndexMetaRow(null, 'entityId')).toBeNull();
    expect(parseIndexMetaRow(undefined, 'entityTypeAndId')).toBeNull();
    expect(parseIndexMetaRow('invalid', 'entityId')).toBeNull();

    expect(
      parseIndexMetaRow(
        {
          backfilled_revision_id: 12.9,
          backfill_complete: 0,
          entity_cursor_id: 'med_42',
        },
        'entityId'
      )
    ).toEqual({
      backfilledRevisionId: 12,
      backfillComplete: false,
      entityCursor: 'med_42',
    });

    expect(
      parseIndexMetaRow(
        {
          backfilled_revision_id: -5,
          backfill_complete: 1,
          entity_cursor_id: '',
        },
        'entityId'
      )
    ).toEqual({
      backfilledRevisionId: 0,
      backfillComplete: true,
    });

    expect(
      parseIndexMetaRow(
        {
          backfilled_revision_id: 7.4,
          backfill_complete: 0,
          entity_cursor_type: 'event',
          entity_cursor_id: 'evt_9',
        },
        'entityTypeAndId'
      )
    ).toEqual({
      backfilledRevisionId: 7,
      backfillComplete: false,
      entityCursor: { entityType: 'event', entityId: 'evt_9' },
    });

    expect(
      parseIndexMetaRow(
        {
          backfilled_revision_id: Number.NaN,
          backfill_complete: 0,
          entity_cursor_type: 'event',
          entity_cursor_id: '',
        },
        'entityTypeAndId'
      )
    ).toEqual({
      backfilledRevisionId: 0,
      backfillComplete: false,
    });
  });

  it('falls back when cursor columns are missing and rethrows non-matching errors in loadIndexMetaRow', async () => {
    const queriedSql: string[] = [];
    const { db } = makeFakeDb({
      first: async (sql) => {
        queriedSql.push(sql);
        if (sql.includes('entity_cursor_id')) {
          throw new Error('D1_ERROR', {
            cause: new Error('SQLITE_ERROR: no such column: entity_cursor_id'),
          });
        }
        return { backfilled_revision_id: 9, backfill_complete: 0 };
      },
    });

    const loaded = await loadIndexMetaRow({
      db,
      cursorMode: 'entityId',
      metaWithCursorSql: 'SELECT backfilled_revision_id, backfill_complete, entity_cursor_id FROM meta',
      fallbackMetaSql: 'SELECT backfilled_revision_id, backfill_complete FROM meta',
      missingCursorColumnSubstring: 'entity_cursor_id',
    });
    expect(loaded).toEqual({
      meta: { backfilledRevisionId: 9, backfillComplete: false },
      hasEntityCursorColumns: false,
    });
    expect(queriedSql).toHaveLength(2);

    const { db: failingDb } = makeFakeDb({
      first: async () => {
        throw new Error('SQLITE_ERROR: no such table: meta');
      },
    });
    await expect(
      loadIndexMetaRow({
        db: failingDb,
        cursorMode: 'entityId',
        metaWithCursorSql: 'SELECT backfilled_revision_id, backfill_complete, entity_cursor_id FROM meta',
        fallbackMetaSql: 'SELECT backfilled_revision_id, backfill_complete FROM meta',
        missingCursorColumnSubstring: 'entity_cursor_id',
      })
    ).rejects.toThrow(/no such table/);
  });

  it('marks all supplied schema capability flags via markIndexBackfillCapabilities', () => {
    const { db } = makeFakeDb({});
    markIndexBackfillCapabilities(db, [
      'portraitMediaLinks',
      'portraitMediaLinksTable',
      'portraitMediaLinksMetaSeeded',
    ]);
    expect(getD1SchemaCapability(db, 'portraitMediaLinks')).toBe(true);
    expect(getD1SchemaCapability(db, 'portraitMediaLinksTable')).toBe(true);
    expect(getD1SchemaCapability(db, 'portraitMediaLinksMetaSeeded')).toBe(true);
  });

  it('detects soft-delete mutation ops and deduplicates final ops by entity key', () => {
    expect(isSoftDeleteMutationOp(makeOp({ soft_delete: true, after_json: { id: 'med_1' } }))).toBe(true);
    expect(isSoftDeleteMutationOp(makeOp({ action: 'delete', after_json: { id: 'med_1' } }))).toBe(true);
    expect(isSoftDeleteMutationOp(makeOp({ action: 'update', after_json: null }))).toBe(true);
    expect(isSoftDeleteMutationOp(makeOp({ action: 'update', after_json: { id: 'med_1' } }))).toBe(false);

    const ops: AtomicMutationOp[] = [
      makeOp({ entity_type: 'person', entity_id: 'per_1', summary: 'Ignored person' }),
      makeOp({ entity_type: 'media', entity_id: 'med_1', action: 'create', summary: 'First write' }),
      makeOp({
        entity_type: 'media',
        entity_id: 'med_1',
        action: 'delete',
        soft_delete: true,
        after_json: null,
        summary: 'Final delete',
      }),
      makeOp({ entity_type: 'event', entity_id: 'evt_1', action: 'create', summary: 'Event create' }),
    ];

    const finalOps = collectFinalMutationOps(
      ops,
      (entityType): entityType is 'media' | 'event' => entityType === 'media' || entityType === 'event'
    );
    expect([...finalOps.keys()]).toEqual(['media:med_1', 'event:evt_1']);
    expect(finalOps.get('media:med_1')?.summary).toBe('Final delete');
    expect(finalOps.get('event:evt_1')?.summary).toBe('Event create');
  });

  it('runs composite-cursor entity backfill with bounded batches, malformed-row handling, and empty final page completion', async () => {
    let pageCalls = 0;
    const { db, batchCalls, runCalls } = makeFakeDb({
      first: async () => ({ backfilled_revision_id: 2, backfill_complete: 0 }),
      all: async () => {
        pageCalls += 1;
        if (pageCalls === 1) {
          return [
            { entity_type: 'event', entity_id: 'evt_1', data_json: '{bad json', current_revision_id: 5 },
            { entity_type: 'person', entity_id: 'per_skip', data_json: '{}', current_revision_id: 6 },
          ];
        }
        return [];
      },
    });

    const firstStep = await runEntityIndexBackfill({
      db,
      options: { batchSize: 2, maxBatches: 1, nowIso: '2026-12-10T12:00:00.000Z' },
      cursorMode: 'entityTypeAndId',
      metaWithCursorSql: 'SELECT * FROM meta',
      pageQuerySql: 'SELECT * FROM entities',
      insertBatchSql: 'INSERT INTO idx VALUES (?)',
      upsertMetaWithCursorSql: 'UPSERT META WITH CURSOR',
      capabilityKeys: ['readingSourceLinks', 'readingSourceLinksTable', 'readingSourceLinksMetaSeeded'],
      isValidEntityType: (v): v is 'event' | 'media' => v === 'event' || v === 'media',
      extractRows: (entityType, entityId, payload) =>
        entityType === 'event' && payload === null ? [{ sentinel: true, entityId }] : [],
    });

    expect(firstStep).toEqual({
      complete: false,
      backfilledRevisionId: 6,
      entitiesScanned: 2,
      linksInserted: 1,
      nextEntityCursor: { entityType: 'event', entityId: 'evt_1' },
    });
    expect(batchCalls).toHaveLength(1);
    expect(batchCalls[0]).toEqual([
      { sql: 'INSERT INTO idx VALUES (?)', binds: [JSON.stringify([{ sentinel: true, entityId: 'evt_1' }])] },
      { sql: 'UPSERT META WITH CURSOR', binds: [6, 0, '2026-12-10T12:00:00.000Z', 'event', 'evt_1'] },
    ]);

    const secondStep = await runEntityIndexBackfill({
      db,
      options: {
        batchSize: 2,
        maxBatches: 1,
        entityCursor: { entityType: 'event', entityId: 'evt_1' },
        nowIso: '2026-12-10T12:01:00.000Z',
      },
      cursorMode: 'entityTypeAndId',
      metaWithCursorSql: 'SELECT * FROM meta',
      pageQuerySql: 'SELECT * FROM entities',
      insertBatchSql: 'INSERT INTO idx VALUES (?)',
      upsertMetaWithCursorSql: 'UPSERT META WITH CURSOR',
      capabilityKeys: ['readingSourceLinks', 'readingSourceLinksTable', 'readingSourceLinksMetaSeeded'],
      isValidEntityType: (v): v is 'event' | 'media' => v === 'event' || v === 'media',
      extractRows: () => [],
    });

    expect(secondStep).toEqual({
      complete: true,
      backfilledRevisionId: 2,
      entitiesScanned: 0,
      linksInserted: 0,
    });
    expect(runCalls).toEqual([
      { sql: 'UPSERT META WITH CURSOR', binds: [2, 1, '2026-12-10T12:01:00.000Z', null, null] },
    ]);
    expect(getD1SchemaCapability(db, 'readingSourceLinks')).toBe(true);
  });
});
