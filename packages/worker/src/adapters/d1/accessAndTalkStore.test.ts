import { asSha256Hex } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import { D1AccessAndTalkStore } from './accessAndTalkStore.js';
import { getD1SchemaCapability } from './schemaCapabilities.js';

interface RecordedStatement {
  readonly sql: string;
  readonly args: unknown[];
}

interface MockD1Handlers {
  readonly first?: (sql: string, args: unknown[]) => unknown;
  readonly all?: (sql: string, args: unknown[]) => { results: unknown[] };
  readonly run?: (sql: string, args: unknown[]) => { meta: { changes?: number } };
}

function makeMockD1(handlers: MockD1Handlers): {
  db: D1Database;
  calls: { first: RecordedStatement[]; all: RecordedStatement[]; run: RecordedStatement[] };
} {
  const calls = {
    first: [] as RecordedStatement[],
    all: [] as RecordedStatement[],
    run: [] as RecordedStatement[],
  };

  const prepare = (sql: string): D1PreparedStatement => {
    const createBound = (args: unknown[]): D1PreparedStatement => {
      const stmt = {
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
    batch: async () => [],
  } as unknown as D1Database;

  return { db, calls };
}

const SAMPLE_TALK_ROW = {
  comment_id: 1,
  entity_type: 'person',
  entity_id: 'per-sidney',
  author_id: 'alex@example.com',
  author_name: 'Alex Garcia',
  body_md: 'Verify census year for Sidney Jones.',
  created_at: '2026-12-25T00:00:00Z',
  edited_at: null,
  deleted_at: null,
};

const SAMPLE_USER_ROW = {
  email: 'steward@example.org',
  display_name: 'Morgan Lee',
  role: 'admin',
  added_by: 'alex@example.com',
  added_at: '2026-12-01T00:00:00Z',
  last_login_at: '2026-12-20T00:00:00Z',
  calendar_token_nonce: 2,
  podcast_token_nonce: 3,
  research_email_opt_out: 1,
};

const SAMPLE_INVITE_ROW = {
  token: 'inv-token-1',
  label: 'Taylor Brown invite',
  created_by: 'steward@example.org',
  created_at: '2026-12-10T00:00:00Z',
  expires_at: '2027-01-10T00:00:00Z',
  revoked_at: null,
  uses: 0,
  last_used_at: null,
};

const TOKEN_HASH = asSha256Hex('c'.repeat(64));

const SAMPLE_MAGIC_LINK_ROW = {
  token_hash: TOKEN_HASH,
  email: 'alex@example.com',
  invite_token: 'inv-token-1',
  next_path: '/person/sidney-jones',
  expires_at: '2026-12-26T00:00:00Z',
  used_at: null,
};

const SAMPLE_AGENT_TOKEN_ROW = {
  token_id: 'tok-1',
  token_hash: TOKEN_HASH,
  label: 'archive.example.com CI',
  scope: 'write_batch' as const,
  created_by: 'steward@example.org',
  created_at: '2026-12-15T00:00:00Z',
  revoked_at: null,
};

describe('D1AccessAndTalkStore', () => {
  it('handles talk comment list, insert (success and null error), and soft delete', async () => {
    let returnNullInsert = false;
    let deleteChanges = 1;
    const { db, calls } = makeMockD1({
      all: () => ({ results: [SAMPLE_TALK_ROW] }),
      first: () => (returnNullInsert ? null : SAMPLE_TALK_ROW),
      run: () => ({ meta: deleteChanges === -1 ? {} : { changes: deleteChanges } }),
    });
    const store = new D1AccessAndTalkStore(db);

    const comments = await store.listTalkComments('person', 'per-sidney');
    expect(comments).toHaveLength(1);
    expect(comments[0]?.author_name).toBe('Alex Garcia');

    const inserted = await store.insertTalkComment({
      entity_type: 'person',
      entity_id: 'per-sidney',
      author_id: 'alex@example.com',
      author_name: 'Alex Garcia',
      body_md: 'Verify census year for Sidney Jones.',
      created_at: '2026-12-25T00:00:00Z',
    });
    expect(inserted.comment_id).toBe(1);

    returnNullInsert = true;
    await expect(
      store.insertTalkComment({
        entity_type: 'person',
        entity_id: 'per-sidney',
        author_id: 'alex@example.com',
        author_name: 'Alex Garcia',
        body_md: 'Fail case',
        created_at: '2026-12-25T00:00:00Z',
      })
    ).rejects.toThrow('Failed to insert talk comment.');

    expect(await store.softDeleteTalkComment(1, '2026-12-25T01:00:00Z')).toBe(true);
    deleteChanges = 0;
    expect(await store.softDeleteTalkComment(99, '2026-12-25T01:00:00Z')).toBe(false);
    deleteChanges = -1;
    expect(await store.softDeleteTalkComment(99, '2026-12-25T01:00:00Z')).toBe(false);
    expect(calls.run).toHaveLength(3);
  });

  it('handles user CRUD, email normalization, token nonce bumps, research opt-out, and optional column fallbacks', async () => {
    let userRow: unknown = SAMPLE_USER_ROW;
    let throwOptOutMissing = false;
    let throwNonceMissing = false;
    let throwOtherErrorOnFull = false;
    let throwOtherErrorOnMiddle = false;
    let nonceReturn: unknown = { calendar_token_nonce: 3, podcast_token_nonce: 4 };
    let changes = 1;

    const { db, calls } = makeMockD1({
      first: (sql) => {
        if (sql.includes('research_email_opt_out') && sql.includes('SELECT')) {
          if (throwOtherErrorOnFull) {
            throw new Error('SQLITE_CORRUPT');
          }
          if (throwOptOutMissing) {
            throw new Error('D1_ERROR', { cause: new Error('no such column: research_email_opt_out') });
          }
        }
        if (
          sql.includes('calendar_token_nonce') &&
          sql.includes('SELECT') &&
          !sql.includes('research_email_opt_out')
        ) {
          if (throwOtherErrorOnMiddle) {
            throw new Error('SQLITE_ERROR: disk full');
          }
          if (throwNonceMissing) {
            throw new Error('has no column named calendar_token_nonce');
          }
        }
        if (sql.includes('RETURNING calendar_token_nonce') || sql.includes('RETURNING podcast_token_nonce')) {
          return nonceReturn;
        }
        return userRow;
      },
      all: () => ({ results: [SAMPLE_USER_ROW] }),
      run: () => ({ meta: { changes } }),
    });
    const store = new D1AccessAndTalkStore(db);

    const loaded = await store.getUser('  Steward@Example.ORG ');
    expect(loaded?.email).toBe('steward@example.org');
    expect(loaded?.research_email_opt_out).toBe(true);
    expect(calls.first.at(-1)?.args).toEqual(['steward@example.org']);

    // First optional-column fallback (missing research_email_opt_out).
    throwOptOutMissing = true;
    userRow = {
      email: 'alex@example.com',
      display_name: 'Alex Garcia',
      role: 'editor',
      added_by: 'steward@example.org',
      added_at: '2026-12-01T00:00:00Z',
      last_login_at: null,
      calendar_token_nonce: 2,
      podcast_token_nonce: 2,
    };
    const midFallback = await store.getUser('Alex@Example.COM');
    expect(midFallback?.calendar_token_nonce).toBe(2);
    expect(midFallback?.research_email_opt_out).toBeUndefined();

    // Second optional-column fallback (missing calendar_token_nonce / podcast_token_nonce).
    throwNonceMissing = true;
    userRow = {
      email: 'alex@example.com',
      display_name: 'Alex Garcia',
      role: 'viewer',
      added_by: 'steward@example.org',
      added_at: '2026-12-01T00:00:00Z',
      last_login_at: null,
    };
    const legacyFallback = await store.getUser('alex@example.com');
    expect(legacyFallback?.role).toBe('viewer');
    expect(legacyFallback?.calendar_token_nonce).toBeUndefined();

    // Not found returns null.
    userRow = null;
    expect(await store.getUser('missing@example.com')).toBeNull();

    // Non-optional-column errors rethrow from outer and inner catches.
    throwOtherErrorOnMiddle = true;
    await expect(store.getUser('alex@example.com')).rejects.toThrow('disk full');
    throwOtherErrorOnMiddle = false;
    throwOtherErrorOnFull = true;
    await expect(store.getUser('alex@example.com')).rejects.toThrow('SQLITE_CORRUPT');
    throwOtherErrorOnFull = false;
    throwOptOutMissing = false;
    throwNonceMissing = false;

    expect(await store.listUsers()).toHaveLength(1);

    userRow = SAMPLE_USER_ROW;
    const upserted = await store.upsertUser({
      email: '  Steward@Example.ORG ',
      display_name: 'Morgan Lee',
      role: 'admin',
      added_by: 'alex@example.com',
      added_at: '2026-12-01T00:00:00Z',
      last_login_at: '2026-12-20T00:00:00Z',
    });
    expect(upserted.email).toBe('steward@example.org');

    userRow = null;
    await expect(
      store.upsertUser({
        email: 'Taylor@Example.COM',
        display_name: 'Taylor Brown',
        role: 'editor',
        added_by: 'steward@example.org',
        added_at: '2026-12-01T00:00:00Z',
        last_login_at: null,
      })
    ).rejects.toThrow("Failed to upsert user 'taylor@example.com'.");

    userRow = { ...SAMPLE_USER_ROW, role: 'editor' };
    expect((await store.updateUserRole('Steward@Example.ORG', 'editor'))?.role).toBe('editor');
    userRow = null;
    expect(await store.updateUserRole('nobody@example.com', 'viewer')).toBeNull();

    expect(await store.deleteUser('  Taylor@Example.COM ')).toBe(true);
    changes = 0;
    expect(await store.deleteUser('missing@example.com')).toBe(false);

    await store.touchUserLogin('  Alex@Example.COM ', '2026-12-25T02:00:00Z');
    expect(calls.run.at(-1)?.args).toEqual(['2026-12-25T02:00:00Z', 'alex@example.com']);

    expect(await store.bumpUserCalendarTokenNonce('  Alex@Example.COM ')).toBe(3);
    expect(await store.bumpUserPodcastTokenNonce('  Alex@Example.COM ')).toBe(4);
    nonceReturn = { calendar_token_nonce: 'bad', podcast_token_nonce: 'bad' };
    expect(await store.bumpUserCalendarTokenNonce('alex@example.com')).toBeNull();
    expect(await store.bumpUserPodcastTokenNonce('alex@example.com')).toBeNull();
    nonceReturn = null;
    expect(await store.bumpUserCalendarTokenNonce('missing@example.com')).toBeNull();
    expect(await store.bumpUserPodcastTokenNonce('missing@example.com')).toBeNull();

    changes = 1;
    expect(await store.setUserResearchEmailOptOut('  Alex@Example.COM ', true)).toBe(true);
    expect(calls.run.at(-1)?.args).toEqual([1, 'alex@example.com']);
    changes = 0;
    expect(await store.setUserResearchEmailOptOut('missing@example.com', false)).toBe(false);
    expect(calls.run.at(-1)?.args).toEqual([0, 'missing@example.com']);
  });

  it('handles invite CRUD and not-found / error branches', async () => {
    let inviteRow: unknown = SAMPLE_INVITE_ROW;
    let changes = 1;
    const { db } = makeMockD1({
      first: () => inviteRow,
      all: () => ({ results: [SAMPLE_INVITE_ROW] }),
      run: () => ({ meta: { changes } }),
    });
    const store = new D1AccessAndTalkStore(db);

    expect((await store.getInvite('inv-token-1'))?.label).toBe('Taylor Brown invite');
    inviteRow = null;
    expect(await store.getInvite('missing')).toBeNull();

    expect(await store.listInvites()).toHaveLength(1);

    inviteRow = SAMPLE_INVITE_ROW;
    expect((await store.createInvite(SAMPLE_INVITE_ROW)).token).toBe('inv-token-1');

    inviteRow = null;
    await expect(store.createInvite(SAMPLE_INVITE_ROW)).rejects.toThrow(
      "Failed to create invite 'inv-token-1'."
    );

    await expect(store.recordInviteUse('inv-token-1', '2026-12-25T03:00:00Z')).resolves.toBeUndefined();
    expect(await store.revokeInvite('inv-token-1', '2026-12-25T03:00:00Z')).toBe(true);
    changes = 0;
    expect(await store.revokeInvite('inv-token-1', '2026-12-25T03:00:00Z')).toBe(false);
  });

  it('handles magic link CRUD, next_path column fallbacks, replay null returns, and non-column errors', async () => {
    const { db, calls } = makeMockD1({
      first: (sql) => {
        if (sql.includes('COUNT(*)')) {
          return { count: 3 };
        }
        return SAMPLE_MAGIC_LINK_ROW;
      },
      run: () => ({ meta: { changes: 1 } }),
    });
    const store = new D1AccessAndTalkStore(db);

    await store.insertMagicLink({
      token_hash: TOKEN_HASH,
      email: '  Alex@Example.COM ',
      invite_token: 'inv-token-1',
      expires_at: '2026-12-26T00:00:00Z',
      used_at: null,
    });
    expect(calls.run.at(-1)?.args[1]).toBe('alex@example.com');
    expect(calls.run.at(-1)?.args[3]).toBeNull();
    expect(getD1SchemaCapability(db, 'magicLinksNextPath')).toBe(true);

    const loaded = await store.getMagicLink(TOKEN_HASH);
    expect(loaded?.next_path).toBe('/person/sidney-jones');

    expect(await store.countRecentMagicLinks('  Alex@Example.COM ', '2026-12-25T00:00:00Z')).toBe(3);

    const consumed = await store.consumeMagicLink(TOKEN_HASH, '2026-12-25T04:00:00Z');
    expect(consumed?.next_path).toBe('/person/sidney-jones');

    // Legacy fallback when next_path column is missing across insert, get, and consume.
    const { db: legacyDb, calls: legacyCalls } = makeMockD1({
      run: (sql) => {
        if (sql.includes('next_path')) {
          throw new Error('has no column named next_path');
        }
        return { meta: { changes: 1 } };
      },
      first: (sql) => {
        if (sql.includes('COUNT(*)')) {
          return null;
        }
        if (sql.includes('next_path')) {
          throw new Error('no such column: next_path');
        }
        return {
          token_hash: TOKEN_HASH,
          email: 'zhang@example.org',
          invite_token: null,
          expires_at: '2026-12-26T00:00:00Z',
          used_at: null,
        };
      },
    });
    const legacyStore = new D1AccessAndTalkStore(legacyDb);
    await legacyStore.insertMagicLink({
      token_hash: TOKEN_HASH,
      email: 'zhang@example.org',
      invite_token: null,
      next_path: '/places',
      expires_at: '2026-12-26T00:00:00Z',
      used_at: null,
    });
    expect(getD1SchemaCapability(legacyDb, 'magicLinksNextPath')).toBe(false);

    // Subsequent calls go straight to legacy SQL without retrying next_path.
    const beforeDirect = legacyCalls.first.length;
    expect((await legacyStore.getMagicLink(TOKEN_HASH))?.next_path).toBeNull();
    expect(legacyCalls.first[beforeDirect]?.sql).not.toContain('next_path');
    expect((await legacyStore.consumeMagicLink(TOKEN_HASH, '2026-12-25T04:00:00Z'))?.next_path).toBeNull();
    expect(await legacyStore.countRecentMagicLinks('zhang@example.org', '2026-12-25T00:00:00Z')).toBe(0);

    // Separate legacy DBs hit catch blocks inside getMagicLink and consumeMagicLink directly.
    const { db: getMissDb } = makeMockD1({
      first: (sql) => {
        if (sql.includes('next_path')) {
          throw new Error('no such column: next_path');
        }
        return null;
      },
    });
    expect(await new D1AccessAndTalkStore(getMissDb).getMagicLink(TOKEN_HASH)).toBeNull();
    expect(getD1SchemaCapability(getMissDb, 'magicLinksNextPath')).toBe(false);

    const { db: consumeMissDb } = makeMockD1({
      first: (sql) => {
        if (sql.includes('next_path')) {
          throw new Error('no such column: next_path');
        }
        return null;
      },
    });
    expect(
      await new D1AccessAndTalkStore(consumeMissDb).consumeMagicLink(TOKEN_HASH, '2026-12-25T04:00:00Z')
    ).toBeNull();
    expect(getD1SchemaCapability(consumeMissDb, 'magicLinksNextPath')).toBe(false);

    // Non-column errors rethrow.
    const { db: errDb } = makeMockD1({
      run: () => {
        throw new Error('SQLITE_FULL');
      },
      first: () => {
        throw new Error('SQLITE_FULL');
      },
    });
    const errStore = new D1AccessAndTalkStore(errDb);
    await expect(
      errStore.insertMagicLink({
        token_hash: TOKEN_HASH,
        email: 'alex@example.com',
        invite_token: null,
        expires_at: '2026-12-26T00:00:00Z',
        used_at: null,
      })
    ).rejects.toThrow('SQLITE_FULL');
    await expect(errStore.getMagicLink(TOKEN_HASH)).rejects.toThrow('SQLITE_FULL');
    await expect(errStore.consumeMagicLink(TOKEN_HASH, '2026-12-25T04:00:00Z')).rejects.toThrow(
      'SQLITE_FULL'
    );
  });

  it('handles agent token CRUD, not-found, null insert error, and revoke', async () => {
    let tokenRow: unknown = SAMPLE_AGENT_TOKEN_ROW;
    let changes = 1;
    const { db } = makeMockD1({
      first: () => tokenRow,
      all: () => ({ results: [SAMPLE_AGENT_TOKEN_ROW] }),
      run: () => ({ meta: { changes } }),
    });
    const store = new D1AccessAndTalkStore(db);

    expect((await store.findActiveAgentTokenByHash(TOKEN_HASH))?.token_id).toBe('tok-1');
    tokenRow = null;
    expect(await store.findActiveAgentTokenByHash(TOKEN_HASH)).toBeNull();

    expect(await store.listAgentTokens()).toHaveLength(1);

    tokenRow = SAMPLE_AGENT_TOKEN_ROW;
    expect((await store.createAgentToken(SAMPLE_AGENT_TOKEN_ROW)).scope).toBe('write_batch');

    tokenRow = null;
    await expect(store.createAgentToken(SAMPLE_AGENT_TOKEN_ROW)).rejects.toThrow(
      "Failed to create agent token 'tok-1'."
    );

    expect(await store.revokeAgentToken('tok-1', '2026-12-25T05:00:00Z')).toBe(true);
    changes = 0;
    expect(await store.revokeAgentToken('tok-1', '2026-12-25T05:00:00Z')).toBe(false);
  });

  it('persists and counts personal share email rate-limit events and lazily creates table on pre-0023 DBs', async () => {
    let tableCreated = false;
    const rows: { sender_email: string; sent_at: string }[] = [];
    const { db } = makeMockD1({
      run: (sql, params) => {
        if (sql.includes('CREATE TABLE IF NOT EXISTS personal_share_email_log')) {
          tableCreated = true;
          return { meta: { changes: 0 } };
        }
        if (sql.includes('CREATE INDEX IF NOT EXISTS idx_personal_share_email_log_sender_sent_at')) {
          return { meta: { changes: 0 } };
        }
        if (sql.includes('INSERT INTO personal_share_email_log')) {
          if (!tableCreated) {
            throw new Error('D1_ERROR: no such table: personal_share_email_log');
          }
          rows.push({ sender_email: String(params[0]), sent_at: String(params[1]) });
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      },
      first: (sql, params) => {
        if (sql.includes('FROM personal_share_email_log')) {
          if (!tableCreated) {
            throw new Error('D1_ERROR: no such table: personal_share_email_log');
          }
          const sender = String(params[0]);
          const since = String(params[1]);
          const count = rows.filter((r) => r.sender_email === sender && r.sent_at > since).length;
          return { count };
        }
        return null;
      },
    });

    const store = new D1AccessAndTalkStore(db);
    // Lazily creates table on first count query
    expect(await store.countRecentPersonalShareEmails('  Alex@Example.COM ', '2026-12-25T00:00:00Z')).toBe(0);
    expect(tableCreated).toBe(true);

    await store.recordPersonalShareEmailSend('Alex@Example.COM', '2026-12-25T01:00:00Z');
    await store.recordPersonalShareEmailSend('alex@example.com', '2026-12-25T02:00:00Z');
    expect(await store.countRecentPersonalShareEmails('alex@example.com', '2026-12-25T00:30:00Z')).toBe(2);
    expect(await store.countRecentPersonalShareEmails('alex@example.com', '2026-12-25T01:30:00Z')).toBe(1);
  });
});
