import { asRevisionId } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import { D1AccessAndTalkStore } from './accessAndTalkStore.js';
import {
  buildCommittedRevisionRecord,
  chunkJsonArrayWithRanges,
  ensureAdditiveColumns,
  ensureCachedAdditiveColumns,
  extractErrorMessages,
  isDuplicateRevisionBatchError,
  isInvalidChangeKindCheckError,
  isMissingChangesetSchemaError,
  isMissingColumnError,
  isMissingMediaUrlReferencesSchemaError,
  isMissingPersonNarrativeLinksSchemaError,
  isMissingPortraitMediaLinksSchemaError,
  isMissingReadingSourceLinksSchemaError,
  isMissingTableError,
  isSqliteConstraintError,
  isTransientD1Error,
  isTransientSqliteBusyError,
  parseJsonObject,
  prepareD1Statement,
  resolveSlugForOp,
  rowToEntityPayload,
  utf8ByteLength,
  withTransientD1Retry,
} from './sqlHelpers.js';

describe('d1 sqlHelpers seam', () => {
  it('computes exact UTF-8 byte lengths matching TextEncoder for ASCII, multi-byte, surrogate pairs, and lone surrogates', () => {
    const encoder = new TextEncoder();
    const samples = [
      '',
      'hello world',
      '\u0000\u007f',
      '\u0080\u07ff',
      '\u0800\ud7ff\ue000\uffff',
      'café naïve résumé Ω λ',
      'Åsa Lindström, Willem van der Meer, Łukasz Świątek-Żółć',
      '家族の記録 — 1880年 €',
      '🌳📜𝄞👨‍👩‍👧‍👦',
      '\ud800',
      '\udbff',
      '\udc00',
      '\udfff',
      '\ud800A',
      'A\udc00B',
      '\udc00\ud800',
      '\ud800\ud800\udc00',
      `mixed-\u00e9-\u4e2d-🌳-\ud800-\udc00-end`,
    ];

    for (const sample of samples) {
      expect(utf8ByteLength(sample)).toBe(encoder.encode(sample).length);
    }
  });

  it('chunks large JSON arrays under the D1 parameter byte cap with accurate index ranges for ASCII, multi-byte UTF-8, emoji, and lone surrogates', () => {
    const encoder = new TextEncoder();
    const payload = 'x'.repeat(250_000);
    const items = [payload, payload, payload, payload, payload];
    const chunks = chunkJsonArrayWithRanges(items);

    expect(chunks.length).toBeGreaterThan(1);
    const reconstructed: unknown[] = [];
    let expectedStart = 0;
    for (const chunk of chunks) {
      expect(chunk.start).toBe(expectedStart);
      expect(encoder.encode(chunk.json).length).toBeLessThanOrEqual(900_000);
      const parsed = JSON.parse(chunk.json) as unknown[];
      expect(parsed.length).toBe(chunk.count);
      reconstructed.push(...parsed);
      expectedStart += chunk.count;
    }
    expect(reconstructed).toEqual(items);

    // Multi-byte UTF-8 (2-byte, 3-byte, 4-byte emoji surrogate pairs, and lone surrogates) crossing 900 KB
    const multiBytePayloads = [
      'é'.repeat(160_000), // 320 KB UTF-8
      '漢'.repeat(110_000), // 330 KB UTF-8
      '🌳'.repeat(80_000), // 320 KB UTF-8 (surrogate pairs)
      `prefix-\ud800-${'a'.repeat(300_000)}-\udc00`, // lone surrogates + ASCII > 300 KB
      '家族🌳é'.repeat(50_000), // mixed 1/2/3/4-byte > 600 KB
    ];
    const multiChunks = chunkJsonArrayWithRanges(multiBytePayloads);
    expect(multiChunks.length).toBeGreaterThanOrEqual(2);
    let multiStart = 0;
    const multiReconstructed: unknown[] = [];
    for (const chunk of multiChunks) {
      expect(chunk.start).toBe(multiStart);
      expect(encoder.encode(chunk.json).length).toBeLessThanOrEqual(900_000);
      const parsed = JSON.parse(chunk.json) as unknown[];
      expect(parsed.length).toBe(chunk.count);
      multiReconstructed.push(...parsed);
      multiStart += chunk.count;
    }
    expect(multiReconstructed).toEqual(multiBytePayloads);
  });

  it('detects missing-table and missing-column errors across direct, primitive, nested cause, and cyclic errors', () => {
    // Direct Error instances (case-insensitive)
    expect(isMissingTableError(new Error('D1_ERROR: no such table: page_visit_daily'))).toBe(true);
    expect(isMissingTableError(new Error('SQLITE_ERROR: NO SUCH TABLE: plugin_settings'))).toBe(true);
    expect(isMissingTableError(new Error('D1_ERROR: no such column: worker_version_id'))).toBe(false);
    expect(isMissingTableError(new Error('SQLITE_BUSY: database is locked'))).toBe(false);

    expect(isMissingColumnError(new Error('D1_ERROR: no such column: source_url'))).toBe(true);
    expect(isMissingColumnError(new Error('SQLITE_ERROR: NO SUCH COLUMN: worker_version_id'))).toBe(true);
    expect(isMissingColumnError(new Error('table pronunciation_lexicon has no column named region'))).toBe(
      true
    );
    expect(isMissingColumnError(new Error('TABLE x HAS NO COLUMN NAMED y'))).toBe(true);
    expect(isMissingColumnError(new Error('D1_ERROR: no such table: site_update_runs'))).toBe(false);

    // Primitive string throws and non-matching values
    expect(isMissingTableError('no such table: plugin_setting_secrets')).toBe(true);
    expect(isMissingColumnError('no such column: variants_json')).toBe(true);
    expect(isMissingColumnError('table site_update_checkpoints has no column named worker_version_id')).toBe(
      true
    );
    expect(isMissingTableError('SQLITE_CONSTRAINT')).toBe(false);
    expect(isMissingColumnError('SQLITE_CONSTRAINT')).toBe(false);
    expect(isMissingTableError(null)).toBe(false);
    expect(isMissingTableError(undefined)).toBe(false);
    expect(isMissingColumnError(null)).toBe(false);
    expect(isMissingColumnError(undefined)).toBe(false);

    // Multi-level nested Error.cause chains (including depth > 1 and primitive leaf causes)
    const deepTableErr = new Error('layer 1', {
      cause: new Error('layer 2', {
        cause: new Error('layer 3', {
          cause: new Error('SQLITE_ERROR: no such table: site_update_policy'),
        }),
      }),
    });
    expect(isMissingTableError(deepTableErr)).toBe(true);
    expect(isMissingColumnError(deepTableErr)).toBe(false);

    const deepColumnErr = new Error('layer 1', {
      cause: new Error('layer 2', {
        cause: new Error('layer 3', {
          cause: 'table site_update_checkpoints has no column named worker_version_id',
        }),
      }),
    });
    expect(isMissingColumnError(deepColumnErr)).toBe(true);
    expect(isMissingTableError(deepColumnErr)).toBe(false);

    // Cyclic Error.cause chains terminate cleanly via cycle protection
    const cycleA = new Error('outer error');
    const cycleB = new Error('inner error', { cause: cycleA });
    Object.defineProperty(cycleA, 'cause', { value: cycleB, configurable: true });
    expect(isMissingTableError(cycleA)).toBe(false);
    expect(isMissingColumnError(cycleA)).toBe(false);

    const matchingCycleA = new Error('outer error');
    const matchingCycleB = new Error('no such table: user_onboarding', { cause: matchingCycleA });
    Object.defineProperty(matchingCycleA, 'cause', { value: matchingCycleB, configurable: true });
    expect(isMissingTableError(matchingCycleA)).toBe(true);

    const matchingColumnCycleA = new Error('outer error');
    const matchingColumnCycleB = new Error('no such column: worker_version_id', {
      cause: matchingColumnCycleA,
    });
    Object.defineProperty(matchingColumnCycleA, 'cause', { value: matchingColumnCycleB, configurable: true });
    expect(isMissingColumnError(matchingColumnCycleA)).toBe(true);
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

  it('ensures additive columns with cache hits, missing-table guards, duplicate column races, fatal errors, and onVerified callbacks', async () => {
    const makeFakeDb = (handlers: {
      readonly all?: (sql: string) => Promise<{ results: unknown }>;
      readonly run?: (sql: string) => Promise<unknown>;
      readonly batch?: (
        sqls: string[]
      ) => Promise<Array<{ success: boolean; results: unknown[]; meta: Record<string, unknown> }>>;
      readonly prepareThrows?: Error;
    }): { db: D1Database; allSql: string[]; runSql: string[]; batchSql: string[][] } => {
      const allSql: string[] = [];
      const runSql: string[] = [];
      const batchSql: string[][] = [];
      const db: D1Database = {
        prepare(sql: string) {
          if (handlers.prepareThrows) {
            throw handlers.prepareThrows;
          }
          const stmt = {
            _sql: sql,
            bind: () => stmt as unknown as D1PreparedStatement,
            first: async () => null,
            all: async <T = unknown>() => {
              allSql.push(sql);
              const res = handlers.all ? await handlers.all(sql) : { results: [] };
              return { success: true, results: res.results as T[], meta: {} };
            },
            run: async () => {
              runSql.push(sql);
              if (handlers.run) {
                await handlers.run(sql);
              }
              return { success: true, results: [], meta: { changes: 0 } };
            },
          };
          return stmt as unknown as D1PreparedStatement;
        },
        batch: async <T = Record<string, unknown>>(stmts: D1PreparedStatement[]) => {
          const sqls = stmts.map((s) => (s as unknown as { _sql: string })._sql);
          batchSql.push(sqls);
          if (handlers.batch) {
            return (await handlers.batch(sqls)) as Array<{
              success: boolean;
              results: T[];
              meta: Record<string, unknown>;
            }>;
          }
          if (handlers.run) {
            for (const sql of sqls) {
              runSql.push(sql);
              await handlers.run(sql);
            }
          }
          return sqls.map(() => ({ success: true, results: [] as T[], meta: { changes: 0 } }));
        },
        exec: async () => ({ count: 0, duration: 0 }),
      };
      return { db, allSql, runSql, batchSql };
    };

    const specs = [
      { name: 'col_a', alterSql: 'ALTER TABLE sample ADD COLUMN col_a TEXT' },
      { name: 'col_b', alterSql: 'ALTER TABLE sample ADD COLUMN col_b INTEGER' },
    ] as const;

    // 1) Missing table (empty results) and non-array results return false without altering, caching, or invoking onVerified
    const emptyCache = new WeakSet<D1Database>();
    let verifiedCount = 0;
    const emptyDb = makeFakeDb({ all: async () => ({ results: [] }) });
    expect(
      await ensureCachedAdditiveColumns(emptyDb.db, emptyCache, 'sample', specs, {
        onVerified: () => {
          verifiedCount += 1;
        },
      })
    ).toBe(false);
    expect(emptyDb.runSql).toEqual([]);
    expect(emptyCache.has(emptyDb.db)).toBe(false);
    expect(verifiedCount).toBe(0);

    const nonArrayDb = makeFakeDb({ all: async () => ({ results: null }) });
    expect(await ensureAdditiveColumns(nonArrayDb.db, 'sample', specs)).toBe(false);
    expect(nonArrayDb.runSql).toEqual([]);

    // 2) Adds missing columns (ignoring non-string PRAGMA names), caches WeakSet, and invokes onVerified on both initial check and cache hit
    const partialCache = new WeakSet<D1Database>();
    const verifiedDbs: D1Database[] = [];
    const partialDb = makeFakeDb({
      all: async () => ({ results: [{ name: 'id' }, { name: 42 }, { name: undefined }, { name: 'col_a' }] }),
    });
    expect(
      await ensureCachedAdditiveColumns(partialDb.db, partialCache, 'sample', specs, {
        onVerified: (verifiedDb) => {
          verifiedDbs.push(verifiedDb);
        },
      })
    ).toBe(true);
    expect(partialDb.allSql).toEqual(['PRAGMA table_info(sample)']);
    expect(partialDb.runSql).toEqual(['ALTER TABLE sample ADD COLUMN col_b INTEGER']);
    expect(partialCache.has(partialDb.db)).toBe(true);
    expect(verifiedDbs).toEqual([partialDb.db]);

    // Second call hits cache without running PRAGMA or ALTER, but still invokes onVerified
    expect(
      await ensureCachedAdditiveColumns(partialDb.db, partialCache, 'sample', specs, {
        onVerified: (verifiedDb) => {
          verifiedDbs.push(verifiedDb);
        },
      })
    ).toBe(true);
    expect(partialDb.allSql).toHaveLength(1);
    expect(partialDb.runSql).toHaveLength(1);
    expect(verifiedDbs).toEqual([partialDb.db, partialDb.db]);

    // 3) Case-insensitive duplicate column name race succeeds, caches, and invokes onVerified
    const raceCache = new WeakSet<D1Database>();
    let raceVerified = 0;
    const raceDb = makeFakeDb({
      all: async () => ({ results: [{ name: 'id' }] }),
      run: async (sql) => {
        if (sql.includes('col_a')) {
          throw new Error('D1_ERROR: DUPLICATE COLUMN NAME: col_a');
        }
        throw 'duplicate column name: col_b';
      },
    });
    expect(
      await ensureCachedAdditiveColumns(raceDb.db, raceCache, 'sample', specs, {
        onVerified: () => {
          raceVerified += 1;
        },
      })
    ).toBe(true);
    expect(raceCache.has(raceDb.db)).toBe(true);
    expect(raceVerified).toBe(1);

    // 4) Fatal ALTER errors (Error and non-Error) and PRAGMA errors return false without caching or invoking onVerified
    const fatalCache = new WeakSet<D1Database>();
    let fatalVerified = 0;
    const fatalAlterDb = makeFakeDb({
      all: async () => ({ results: [{ name: 'id' }] }),
      run: async () => {
        throw new Error('SQLITE_READONLY');
      },
    });
    expect(
      await ensureCachedAdditiveColumns(fatalAlterDb.db, fatalCache, 'sample', specs, {
        onVerified: () => {
          fatalVerified += 1;
        },
      })
    ).toBe(false);
    expect(fatalCache.has(fatalAlterDb.db)).toBe(false);
    expect(fatalVerified).toBe(0);

    const fatalStringAlterDb = makeFakeDb({
      all: async () => ({ results: [{ name: 'id' }] }),
      run: async () => {
        throw 'disk full';
      },
    });
    expect(await ensureAdditiveColumns(fatalStringAlterDb.db, 'sample', specs)).toBe(false);

    const throwingPragmaDb = makeFakeDb({ prepareThrows: new Error('D1 unavailable') });
    expect(await ensureCachedAdditiveColumns(throwingPragmaDb.db, fatalCache, 'sample', specs)).toBe(false);
    expect(fatalCache.has(throwingPragmaDb.db)).toBe(false);

    // 5) Zero missing columns returns true without batch or run calls
    const alreadyPresentDb = makeFakeDb({
      all: async () => ({ results: [{ name: 'id' }, { name: 'col_a' }, { name: 'col_b' }] }),
    });
    expect(await ensureAdditiveColumns(alreadyPresentDb.db, 'sample', specs)).toBe(true);
    expect(alreadyPresentDb.batchSql).toEqual([]);
    expect(alreadyPresentDb.runSql).toEqual([]);

    // 6) Multiple missing columns execute in a single db.batch() round-trip without individual run() calls
    const batchedDb = makeFakeDb({
      all: async () => ({ results: [{ name: 'id' }] }),
    });
    expect(await ensureAdditiveColumns(batchedDb.db, 'sample', specs)).toBe(true);
    expect(batchedDb.batchSql).toEqual([
      ['ALTER TABLE sample ADD COLUMN col_a TEXT', 'ALTER TABLE sample ADD COLUMN col_b INTEGER'],
    ]);
    expect(batchedDb.runSql).toEqual([]);

    // 7) Batch duplicate-column race falls back to individual run() statements and propagates fatal errors
    const fallbackFatalDb = makeFakeDb({
      all: async () => ({ results: [{ name: 'id' }] }),
      batch: async () => {
        throw new Error('D1_ERROR: duplicate column name: col_a');
      },
      run: async (sql) => {
        if (sql.includes('col_a')) {
          throw new Error('duplicate column name: col_a');
        }
        throw new Error('SQLITE_READONLY');
      },
    });
    expect(await ensureAdditiveColumns(fallbackFatalDb.db, 'sample', specs)).toBe(false);
    expect(fallbackFatalDb.batchSql).toHaveLength(1);
    expect(fallbackFatalDb.runSql).toEqual([
      'ALTER TABLE sample ADD COLUMN col_a TEXT',
      'ALTER TABLE sample ADD COLUMN col_b INTEGER',
    ]);

    // 8) Batch non-success result falls back cleanly to individual statements
    const softFailBatchDb = makeFakeDb({
      all: async () => ({ results: [{ name: 'id' }] }),
      batch: async () => [{ success: false, results: [], meta: {} }],
    });
    expect(await ensureAdditiveColumns(softFailBatchDb.db, 'sample', specs)).toBe(true);
    expect(softFailBatchDb.runSql).toEqual([
      'ALTER TABLE sample ADD COLUMN col_a TEXT',
      'ALTER TABLE sample ADD COLUMN col_b INTEGER',
    ]);
  });

  it('parses JSON object strings safely and rejects non-strings, arrays, primitives, and malformed JSON', () => {
    expect(parseJsonObject('{"id":"med_1","kind":"portrait"}')).toEqual({
      id: 'med_1',
      kind: 'portrait',
    });
    expect(parseJsonObject('{}')).toEqual({});
    expect(parseJsonObject('')).toBeNull();
    expect(parseJsonObject(null)).toBeNull();
    expect(parseJsonObject(undefined)).toBeNull();
    expect(parseJsonObject(42)).toBeNull();
    expect(parseJsonObject({ id: 'already-object' })).toBeNull();
    expect(parseJsonObject('[1,2,3]')).toBeNull();
    expect(parseJsonObject('"just-a-string"')).toBeNull();
    expect(parseJsonObject('123')).toBeNull();
    expect(parseJsonObject('null')).toBeNull();
    expect(parseJsonObject('{not valid json')).toBeNull();
  });

  it('filters missing-column errors by optional columnSubstring case-insensitively across Error.cause chains', () => {
    const cursorIdErr = new Error('D1_ERROR', {
      cause: new Error('SQLITE_ERROR: table portrait_media_links_meta has no column named ENTITY_CURSOR_ID'),
    });
    expect(isMissingColumnError(cursorIdErr, 'entity_cursor_id')).toBe(true);
    expect(isMissingColumnError(cursorIdErr, 'entity_cursor')).toBe(true);
    expect(isMissingColumnError(cursorIdErr, 'other_column')).toBe(false);

    const noSuchColErr = new Error('SQLITE_ERROR: no such column: entity_cursor_type');
    expect(isMissingColumnError(noSuchColErr, 'entity_cursor')).toBe(true);
    expect(isMissingColumnError(noSuchColErr, 'entity_cursor_id')).toBe(false);

    const unrelatedErr = new Error('SQLITE_BUSY: entity_cursor_id');
    expect(isMissingColumnError(unrelatedErr, 'entity_cursor_id')).toBe(false);
  });

  it('evicts least-recently-used prepared statements once cache reaches limit while retaining hot queries', () => {
    const preparedCalls: string[] = [];
    const fakeDb = {
      prepare(sql: string) {
        preparedCalls.push(sql);
        return { sql } as unknown as D1PreparedStatement;
      },
    } as unknown as D1Database;

    const firstStmt = prepareD1Statement(fakeDb, 'SELECT 0');
    for (let i = 1; i < 64; i += 1) {
      prepareD1Statement(fakeDb, `SELECT ${i}`);
    }
    expect(preparedCalls).toHaveLength(64);

    // Refresh SELECT 0 recency so SELECT 1 becomes the LRU entry.
    expect(prepareD1Statement(fakeDb, 'SELECT 0')).toBe(firstStmt);
    expect(preparedCalls).toHaveLength(64);

    // Adding a 65th distinct query evicts SELECT 1 (LRU), keeping SELECT 0 and caching SELECT 64.
    const newestStmt = prepareD1Statement(fakeDb, 'SELECT 64');
    expect(preparedCalls).toHaveLength(65);
    expect(prepareD1Statement(fakeDb, 'SELECT 64')).toBe(newestStmt);
    expect(prepareD1Statement(fakeDb, 'SELECT 0')).toBe(firstStmt);
    expect(preparedCalls).toHaveLength(65);

    // Re-requesting evicted SELECT 1 triggers a fresh prepare.
    prepareD1Statement(fakeDb, 'SELECT 1');
    expect(preparedCalls).toHaveLength(66);
  });

  it('classifies schema-migration, batch-duplicate, and change-kind constraint errors and extracts row payloads', () => {
    expect(
      isDuplicateRevisionBatchError(new Error('UNIQUE constraint failed: revision_batches.batch_id'))
    ).toBe(true);
    expect(isDuplicateRevisionBatchError(new Error('PRIMARY KEY constraint failed: revision_batches'))).toBe(
      true
    );
    expect(isDuplicateRevisionBatchError(new Error('unrelated'))).toBe(false);

    expect(isInvalidChangeKindCheckError(new Error('CHECK constraint failed: change_kind'))).toBe(true);
    expect(isInvalidChangeKindCheckError(new Error('CHECK constraint failed: other'))).toBe(false);

    expect(isMissingChangesetSchemaError(new Error('no such table: revision_batches'))).toBe(true);
    expect(isMissingChangesetSchemaError(new Error('no such column: change_kind'))).toBe(true);
    expect(isMissingChangesetSchemaError(new Error('has no column named include_in_digest'))).toBe(true);
    expect(isMissingChangesetSchemaError(new Error('unrelated'))).toBe(false);

    expect(isMissingMediaUrlReferencesSchemaError(new Error('no such table: media_url_references'))).toBe(
      true
    );
    expect(
      isMissingMediaUrlReferencesSchemaError(new Error('no such table: media_url_references_meta'))
    ).toBe(true);
    expect(isMissingMediaUrlReferencesSchemaError(new Error('unrelated'))).toBe(false);

    expect(isMissingPortraitMediaLinksSchemaError(new Error('no such table: portrait_media_links'))).toBe(
      true
    );
    expect(
      isMissingPortraitMediaLinksSchemaError(new Error('no such table: portrait_media_links_meta'))
    ).toBe(true);
    expect(isMissingPortraitMediaLinksSchemaError(new Error('unrelated'))).toBe(false);

    expect(isMissingReadingSourceLinksSchemaError(new Error('no such table: reading_source_links'))).toBe(
      true
    );
    expect(
      isMissingReadingSourceLinksSchemaError(new Error('no such table: reading_source_links_meta'))
    ).toBe(true);
    expect(isMissingReadingSourceLinksSchemaError(new Error('unrelated'))).toBe(false);

    expect(isMissingPersonNarrativeLinksSchemaError(new Error('no such table: person_narrative_links'))).toBe(
      true
    );
    expect(
      isMissingPersonNarrativeLinksSchemaError(new Error('no such table: person_narrative_links_meta'))
    ).toBe(true);
    expect(isMissingPersonNarrativeLinksSchemaError(new Error('unrelated'))).toBe(false);

    expect(
      rowToEntityPayload({
        entity_type: 'person',
        entity_id: 'per_1',
        slug: 'sidney-jones',
        data: { id: 'per_1', full_name: 'Sidney Jones' },
        current_revision_id: asRevisionId(1),
        has_primary_source: false,
        deleted_at: null,
        updated_at: '2026-01-01T00:00:00.000Z',
      })
    ).toEqual({ id: 'per_1', full_name: 'Sidney Jones' });
  });
});
