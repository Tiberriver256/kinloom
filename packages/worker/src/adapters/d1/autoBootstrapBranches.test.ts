import { describe, expect, it } from 'vitest';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import {
  CORE_BOOTSTRAP_STATEMENTS,
  ensureD1SchemaBootstrapped,
  ensureDiscussionsAndViewerRoleSchema,
  ensureMagicLinksNextPathColumn,
  ensureMediaUrlReferencesSchema,
  ensurePortraitMediaLinksSchema,
  ensureRevisionsChangeKindIndex,
  ensureRevisionsChangesetColumns,
  ensureRevisionsTypeRevEntityIndex,
  ensureUsersCalendarTokenNonceColumn,
  ensureUsersPodcastTokenNonceColumn,
} from './autoBootstrap.js';
import { getD1SchemaCapability } from './schemaCapabilities.js';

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

describe('autoBootstrap error, fallback, partial migration, and edge branches', () => {
  it('covers ensureRevisionsChangesetColumns missing table, duplicate column races, partial columns, and hard errors', async () => {
    // Missing table (empty PRAGMA result)
    expect(await ensureRevisionsChangesetColumns(makeMockD1({ all: () => ({ results: [] }) }).db)).toBe(
      false
    );

    // Non-array results
    expect(
      await ensureRevisionsChangesetColumns(
        makeMockD1({ all: () => ({ results: undefined as unknown as unknown[] }) }).db
      )
    ).toBe(false);

    // PRAGMA throws
    expect(
      await ensureRevisionsChangesetColumns(
        makeMockD1({
          all: () => {
            throw new Error('SQLITE_BUSY');
          },
        }).db
      )
    ).toBe(false);

    // ALTER change_kind fails with non-duplicate error
    expect(
      await ensureRevisionsChangesetColumns(
        makeMockD1({
          all: () => ({ results: [{ name: 'revision_id' }] }),
          run: () => {
            throw new Error('SQLITE_READONLY');
          },
        }).db
      )
    ).toBe(false);

    // ALTER include_in_digest fails with non-duplicate error when change_kind already exists
    expect(
      await ensureRevisionsChangesetColumns(
        makeMockD1({
          all: () => ({ results: [{ name: 'revision_id' }, { name: 'change_kind' }] }),
          run: () => {
            throw new Error('SQLITE_READONLY');
          },
        }).db
      )
    ).toBe(false);

    // Duplicate column race on both ALTERs succeeds and caches in WeakSet
    const dup = makeMockD1({
      all: () => ({ results: [{ name: 'revision_id' }] }),
      run: () => {
        throw new Error('duplicate column name: change_kind');
      },
    });
    expect(await ensureRevisionsChangesetColumns(dup.db)).toBe(true);
    expect(getD1SchemaCapability(dup.db, 'changesetSchema')).toBe(true);
    const allCountAfterFirst = dup.calls.all.length;
    expect(await ensureRevisionsChangesetColumns(dup.db)).toBe(true);
    expect(dup.calls.all).toHaveLength(allCountAfterFirst);

    // Partial schema with include_in_digest only adds change_kind
    const partial = makeMockD1({
      all: () => ({ results: [{ name: 'revision_id' }, { name: 'include_in_digest' }] }),
    });
    expect(await ensureRevisionsChangesetColumns(partial.db)).toBe(true);
    expect(partial.calls.run).toHaveLength(1);
    expect(partial.calls.run[0]?.sql).toContain('ADD COLUMN change_kind');
  });

  it('covers ensureMagicLinksNextPathColumn, ensureUsersCalendarTokenNonceColumn, and ensureUsersPodcastTokenNonceColumn edge branches', async () => {
    const columnHelpers = [
      { fn: ensureMagicLinksNextPathColumn, col: 'next_path' },
      { fn: ensureUsersCalendarTokenNonceColumn, col: 'calendar_token_nonce' },
      { fn: ensureUsersPodcastTokenNonceColumn, col: 'podcast_token_nonce' },
    ];

    for (const helper of columnHelpers) {
      expect(await helper.fn(makeMockD1({ all: () => ({ results: [] }) }).db)).toBe(false);
      expect(
        await helper.fn(
          makeMockD1({
            all: () => {
              throw new Error('PRAGMA failed');
            },
          }).db
        )
      ).toBe(false);
      expect(
        await helper.fn(
          makeMockD1({
            all: () => ({ results: [{ name: 'id' }] }),
            run: () => {
              throw new Error('SQLITE_READONLY');
            },
          }).db
        )
      ).toBe(false);

      const dupRace = makeMockD1({
        all: () => ({ results: [{ name: 'id' }] }),
        run: () => {
          throw new Error(`duplicate column name: ${helper.col}`);
        },
      });
      expect(await helper.fn(dupRace.db)).toBe(true);
      const countBefore = dupRace.calls.all.length;
      expect(await helper.fn(dupRace.db)).toBe(true);
      expect(dupRace.calls.all).toHaveLength(countBefore);

      // Missing column triggers ALTER TABLE cleanly.
      const added = makeMockD1({ all: () => ({ results: [{ name: 'id' }] }) });
      expect(await helper.fn(added.db)).toBe(true);
      expect(added.calls.run).toHaveLength(1);
      expect(added.calls.run[0]?.sql).toContain(`ADD COLUMN ${helper.col}`);
    }
  });

  it('covers ensureRevisionsTypeRevEntityIndex and ensureRevisionsChangeKindIndex missing table, present index, and errors', async () => {
    const indexHelpers = [
      { fn: ensureRevisionsTypeRevEntityIndex, name: 'idx_revisions_type_rev_entity' },
      { fn: ensureRevisionsChangeKindIndex, name: 'idx_revisions_change_kind_recent' },
    ];

    for (const helper of indexHelpers) {
      // Missing revisions table
      expect(await helper.fn(makeMockD1({ all: () => ({ results: [] }) }).db)).toBe(false);

      // Query throws
      expect(
        await helper.fn(
          makeMockD1({
            all: () => {
              throw new Error('SQLITE_IOERR');
            },
          }).db
        )
      ).toBe(false);

      // Index already present skips CREATE INDEX and caches
      const present = makeMockD1({
        all: () => ({
          results: [
            { type: 'table', name: 'revisions' },
            { type: 'index', name: helper.name },
          ],
        }),
      });
      expect(await helper.fn(present.db)).toBe(true);
      expect(present.calls.run).toHaveLength(0);
      expect(await helper.fn(present.db)).toBe(true);
      expect(present.calls.all).toHaveLength(1);
    }
  });

  it('covers ensureMediaUrlReferencesSchema and ensurePortraitMediaLinksSchema missing prerequisites, cursor errors, duplicate races, and meta states', async () => {
    // Missing base tables
    expect(
      await ensureMediaUrlReferencesSchema(
        makeMockD1({ all: () => ({ results: [{ name: 'entities' }] }) }).db
      )
    ).toBe(false);
    expect(await ensurePortraitMediaLinksSchema(makeMockD1({ all: () => ({ results: [] }) }).db)).toBe(false);

    // sqlite_master throws
    expect(
      await ensureMediaUrlReferencesSchema(
        makeMockD1({
          all: () => {
            throw new Error('boom');
          },
        }).db
      )
    ).toBe(false);
    expect(
      await ensurePortraitMediaLinksSchema(
        makeMockD1({
          all: () => {
            throw new Error('boom');
          },
        }).db
      )
    ).toBe(false);

    // Empty PRAGMA table_info on meta table returns false
    const emptyMediaMeta = makeMockD1({
      all: (sql) => {
        if (sql.includes('sqlite_master')) {
          return {
            results: [
              { name: 'entities' },
              { name: 'revisions' },
              { name: 'media_url_references' },
              { name: 'media_url_references_meta' },
            ],
          };
        }
        return { results: [] };
      },
    });
    expect(await ensureMediaUrlReferencesSchema(emptyMediaMeta.db)).toBe(false);

    const emptyPortraitMeta = makeMockD1({
      all: (sql) => {
        if (sql.includes('sqlite_master')) {
          return {
            results: [
              { name: 'entities' },
              { name: 'portrait_media_links' },
              { name: 'portrait_media_links_meta' },
            ],
          };
        }
        return { results: [] };
      },
    });
    expect(await ensurePortraitMediaLinksSchema(emptyPortraitMeta.db)).toBe(false);

    // Cursor ALTER throws non-duplicate error -> returns false
    const errMediaCursor = makeMockD1({
      all: (sql) => {
        if (sql.includes('sqlite_master')) {
          return {
            results: [
              { name: 'entities' },
              { name: 'revisions' },
              { name: 'media_url_references' },
              { name: 'media_url_references_meta' },
            ],
          };
        }
        return { results: [{ name: 'id' }] };
      },
      run: () => {
        throw new Error('SQLITE_READONLY');
      },
    });
    expect(await ensureMediaUrlReferencesSchema(errMediaCursor.db)).toBe(false);

    const errPortraitCursor = makeMockD1({
      all: (sql) => {
        if (sql.includes('sqlite_master')) {
          return {
            results: [
              { name: 'entities' },
              { name: 'portrait_media_links' },
              { name: 'portrait_media_links_meta' },
            ],
          };
        }
        return { results: [{ name: 'id' }] };
      },
      run: () => {
        throw new Error('SQLITE_READONLY');
      },
    });
    expect(await ensurePortraitMediaLinksSchema(errPortraitCursor.db)).toBe(false);

    // Duplicate column race + backfillComplete=true sets monotonic capability flags
    const mediaDupComplete = makeMockD1({
      all: (sql) => {
        if (sql.includes('sqlite_master')) {
          return {
            results: [
              { name: 'entities' },
              { name: 'revisions' },
              { name: 'media_url_references' },
              { name: 'media_url_references_meta' },
            ],
          };
        }
        return { results: [{ name: 'id' }] };
      },
      run: (sql) => {
        if (sql.includes('ALTER TABLE')) {
          throw new Error('duplicate column name');
        }
        return { meta: { changes: 1 } };
      },
      first: () => ({ backfilled_revision_id: 10, backfill_complete: 1 }),
    });
    expect(await ensureMediaUrlReferencesSchema(mediaDupComplete.db)).toBe(true);
    expect(getD1SchemaCapability(mediaDupComplete.db, 'mediaUrlReferences')).toBe(true);

    const portraitDupComplete = makeMockD1({
      all: (sql) => {
        if (sql.includes('sqlite_master')) {
          return {
            results: [
              { name: 'entities' },
              { name: 'portrait_media_links' },
              { name: 'portrait_media_links_meta' },
            ],
          };
        }
        return { results: [{ name: 'id' }] };
      },
      run: (sql) => {
        if (sql.includes('ALTER TABLE')) {
          throw new Error('duplicate column name');
        }
        return { meta: { changes: 1 } };
      },
      first: () => ({ backfilled_revision_id: 10, backfill_complete: 1 }),
    });
    expect(await ensurePortraitMediaLinksSchema(portraitDupComplete.db)).toBe(true);
    expect(getD1SchemaCapability(portraitDupComplete.db, 'portraitMediaLinks')).toBe(true);
  });

  it('covers ensureDiscussionsAndViewerRoleSchema missing users table, table rebuild variants, already-migrated fast path, and batch errors', async () => {
    // Missing users table
    expect(await ensureDiscussionsAndViewerRoleSchema(makeMockD1({ first: () => null }).db)).toBe(false);

    // Pre-0013 users table without viewer constraint or optional columns uses literal defaults in SELECT
    const oldUsers = makeMockD1({
      first: () => ({
        sql: "CREATE TABLE users (email TEXT PRIMARY KEY, role TEXT CHECK (role IN ('admin', 'editor')))",
      }),
      all: () => ({ results: [{ name: 'email' }, { name: 'display_name' }, { name: 'role' }] }),
    });
    expect(await ensureDiscussionsAndViewerRoleSchema(oldUsers.db)).toBe(true);
    expect(oldUsers.calls.batch).toHaveLength(1);
    const insertSql = oldUsers.calls.batch[0]?.[2]?.sql ?? '';
    expect(insertSql).toContain('1, 1, 0');
    // Cached hit skips subsequent calls.
    expect(await ensureDiscussionsAndViewerRoleSchema(oldUsers.db)).toBe(true);
    expect(oldUsers.calls.first).toHaveLength(1);

    // Users table with viewer constraint missing research_email_opt_out preserves existing nonce columns
    const partialUsers = makeMockD1({
      first: () => ({
        sql: "CREATE TABLE users (email TEXT PRIMARY KEY, role TEXT CHECK (role IN ('admin', 'editor', 'viewer')))",
      }),
      all: () => ({
        results: [{ name: 'email' }, { name: 'calendar_token_nonce' }, { name: 'podcast_token_nonce' }],
      }),
    });
    expect(await ensureDiscussionsAndViewerRoleSchema(partialUsers.db)).toBe(true);
    const partialInsertSql = partialUsers.calls.batch[0]?.[2]?.sql ?? '';
    expect(partialInsertSql).toContain('calendar_token_nonce, podcast_token_nonce, 0');

    // Users table already up to date skips db.batch table rebuild
    const currentUsers = makeMockD1({
      first: () => ({
        sql: "CREATE TABLE users (email TEXT PRIMARY KEY, role TEXT CHECK (role IN ('admin', 'editor', 'viewer')))",
      }),
      all: () => ({
        results: [{ name: 'email' }, { name: 'research_email_opt_out' }],
      }),
    });
    expect(await ensureDiscussionsAndViewerRoleSchema(currentUsers.db)).toBe(true);
    expect(currentUsers.calls.batch).toHaveLength(0);
    expect(currentUsers.calls.run.length).toBeGreaterThan(0);

    // db.batch failure returns false
    const failingUsers = makeMockD1({
      first: () => ({
        sql: "CREATE TABLE users (email TEXT PRIMARY KEY, role TEXT CHECK (role IN ('admin', 'editor')))",
      }),
      all: () => ({ results: [{ name: 'email' }] }),
      batch: () => {
        throw new Error('SQLITE_CONSTRAINT');
      },
    });
    expect(await ensureDiscussionsAndViewerRoleSchema(failingUsers.db)).toBe(false);
  });

  it('covers ensureD1SchemaBootstrapped partial-table bootstrap path and stewardReviews capability', async () => {
    const partialBoot = makeMockD1({
      first: (sql) => {
        if (sql.includes("name IN ('entities', 'site_update_checkpoints'")) {
          return { cnt: 2 };
        }
        return null;
      },
    });
    const res = await ensureD1SchemaBootstrapped(partialBoot.db);
    expect(res).toEqual({
      bootstrapped: true,
      statementsExecuted: CORE_BOOTSTRAP_STATEMENTS.length,
    });
    expect(getD1SchemaCapability(partialBoot.db, 'stewardReviews')).toBe(true);
  });
});
