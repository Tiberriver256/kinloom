import { asRevisionId } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import { D1AccessAndTalkStore } from './accessAndTalkStore.js';
import {
  buildCommittedRevisionRecord,
  chunkJsonArrayWithRanges,
  extractErrorMessages,
  isSqliteConstraintError,
  isTransientD1Error,
  isTransientSqliteBusyError,
  resolveSlugForOp,
  withTransientD1Retry,
} from './sqlHelpers.js';

describe('d1 sqlHelpers seam', () => {
  it('chunks large JSON arrays under the D1 parameter byte cap with accurate index ranges', () => {
    const payload = 'x'.repeat(250_000);
    const items = [payload, payload, payload, payload, payload];
    const chunks = chunkJsonArrayWithRanges(items);

    expect(chunks.length).toBeGreaterThan(1);
    const reconstructed: unknown[] = [];
    let expectedStart = 0;
    for (const chunk of chunks) {
      expect(chunk.start).toBe(expectedStart);
      expect(new TextEncoder().encode(chunk.json).length).toBeLessThanOrEqual(900_000);
      const parsed = JSON.parse(chunk.json) as unknown[];
      expect(parsed.length).toBe(chunk.count);
      reconstructed.push(...parsed);
      expectedStart += chunk.count;
    }
    expect(reconstructed).toEqual(items);
  });

  it('detects SQLite constraint errors and resolves slugs for atomic mutations', () => {
    expect(isSqliteConstraintError(new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed'))).toBe(true);
    expect(isSqliteConstraintError(new Error('CHECK constraint failed: action'))).toBe(true);
    expect(isSqliteConstraintError(new Error('network timeout'))).toBe(false);

    expect(
      resolveSlugForOp({
        entity_type: 'person',
        entity_id: 'per_1',
        action: 'update',
        expected_parent_revision_id: asRevisionId(1),
        summary: 'Update slug',
        has_primary_source: true,
        before_json: null,
        after_json: { id: 'per_1', slug: 'clara-alder' },
      })
    ).toEqual({ updateSlug: true, value: 'clara-alder' });
  });

  it('retries transient SQLITE_BUSY / database locked errors and rethrows non-transient or exhausted errors', async () => {
    expect(isTransientSqliteBusyError(new Error('D1_ERROR: SQLITE_BUSY: database is locked'))).toBe(true);
    expect(
      isTransientSqliteBusyError(new Error('D1 wrapper', { cause: new Error('database table is locked') }))
    ).toBe(true);
    expect(isTransientSqliteBusyError('SQLITE_LOCKED')).toBe(true);
    expect(isTransientSqliteBusyError(new Error('SQLITE_CONSTRAINT'))).toBe(false);

    let attempts = 0;
    const recovered = await withTransientD1Retry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error('D1_ERROR: SQLITE_BUSY: database is locked');
        }
        return 'ok';
      },
      { maxAttempts: 4, baseDelayMs: 1 }
    );
    expect(recovered).toBe('ok');
    expect(attempts).toBe(3);

    let nonTransientAttempts = 0;
    await expect(
      withTransientD1Retry(
        async () => {
          nonTransientAttempts += 1;
          throw new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed');
        },
        { maxAttempts: 4, baseDelayMs: 1 }
      )
    ).rejects.toThrow(/SQLITE_CONSTRAINT/);
    expect(nonTransientAttempts).toBe(1);
  });

  it('builds a RevisionRecord from a committed atomic mutation op', () => {
    const rev = buildCommittedRevisionRecord({
      revisionId: 7,
      parentRevisionId: 6,
      op: {
        entity_type: 'place',
        entity_id: 'plc_1',
        action: 'update',
        expected_parent_revision_id: asRevisionId(6),
        summary: 'Correct coordinates',
        has_primary_source: true,
        before_json: { id: 'plc_1' },
        after_json: { id: 'plc_1', name: 'Harbor' },
      },
      batchId: null,
      author: { author_id: 'editor@example.test', author_name: 'Editor', author_type: 'human' },
      nowIso: '2026-01-02T00:00:00.000Z',
    });

    expect(rev.revision_id).toBe(7);
    expect(rev.parent_revision_id).toBe(6);
    expect(rev.entity_id).toBe('plc_1');
    expect(rev.summary).toBe('Correct coordinates');
  });

  it('extracts nested cause codes, classifies transient D1/transport errors, and gates transport retries for non-idempotent writes', async () => {
    const socketErr = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
    const fetchErr = new TypeError('fetch failed', { cause: socketErr });
    expect(extractErrorMessages(fetchErr)).toEqual(['fetch failed', 'other side closed', 'UND_ERR_SOCKET']);
    expect(isTransientD1Error(fetchErr)).toBe(true);
    expect(isTransientD1Error(fetchErr, { includeTransportErrors: false })).toBe(false);
    expect(isTransientD1Error(new Error('D1_ERROR: Network connection lost.'))).toBe(true);
    expect(isTransientD1Error(new Error('D1_ERROR: Cannot resolve overloaded D1 database'))).toBe(true);
    expect(isTransientD1Error(new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed'))).toBe(false);

    let transportAttempts = 0;
    const recoveredTransport = await withTransientD1Retry(
      async () => {
        transportAttempts += 1;
        if (transportAttempts === 1) {
          throw fetchErr;
        }
        return 'recovered';
      },
      { maxAttempts: 3, baseDelayMs: 1 }
    );
    expect(recoveredTransport).toBe('recovered');
    expect(transportAttempts).toBe(2);

    let nonIdempotentAttempts = 0;
    await expect(
      withTransientD1Retry(
        async () => {
          nonIdempotentAttempts += 1;
          throw fetchErr;
        },
        { maxAttempts: 3, baseDelayMs: 1, retryTransportErrors: false }
      )
    ).rejects.toThrow(/fetch failed/);
    expect(nonIdempotentAttempts).toBe(1);
  });

  it('recovers D1AccessAndTalkStore.getUser across transient SQLITE_BUSY and socket resets', async () => {
    let calls = 0;
    const makeStmt = (): D1PreparedStatement => ({
      bind: () => makeStmt(),
      first: async <T = unknown>() => {
        calls += 1;
        if (calls === 1) {
          throw new Error('D1_ERROR: SQLITE_BUSY: database is locked');
        }
        if (calls === 2) {
          throw new TypeError('fetch failed', {
            cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
          });
        }
        return {
          email: 'steward@example.org',
          display_name: 'Archive Steward',
          role: 'admin',
          added_by: 'bootstrap',
          added_at: '2026-11-27T12:00:00.000Z',
          last_login_at: null,
        } as T;
      },
      all: async () => ({ success: true, results: [], meta: {} }),
      run: async () => ({ success: true, results: [], meta: { changes: 0 } }),
    });
    const fakeDb: D1Database = {
      prepare: () => makeStmt(),
      batch: async () => [],
      exec: async () => ({ count: 0, duration: 0 }),
    };

    const store = new D1AccessAndTalkStore(fakeDb);
    const user = await store.getUser('steward@example.org');
    expect(calls).toBe(3);
    expect(user?.email).toBe('steward@example.org');
    expect(user?.role).toBe('admin');
  });
});
