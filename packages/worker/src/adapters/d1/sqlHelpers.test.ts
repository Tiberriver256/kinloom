import { asRevisionId } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildCommittedRevisionRecord,
  chunkJsonArrayWithRanges,
  isSqliteConstraintError,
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
});
