import {
  type AccessControlStore,
  type EntityReadStore,
  type KinloomSiteConfig,
  KinloomSiteConfigSchema,
  type NonKinshipEntityType,
  type RevisionId,
  type StoredEntityRow,
  type UserRecord,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryArchiveRepository } from '../adapters/inMemory.js';
import { FixedClock } from '../adapters/systemClock.js';
import { KinloomHttpError } from '../errors.js';
import { parseRequestedCalendarCategories } from './calendarService.js';
import { signCalendarToken, verifyCalendarToken } from './calendarToken.js';
import {
  assertFeedReadAccess,
  checkFeedNotModified,
  createFeedRevisionCache,
  createFeedTokenErrors,
  createFeedTokenLifecycle,
  loadActiveFeedEntities,
  parseCommaSeparatedEnumFilter,
  resolveFeedReferenceYear,
  stripTrailingSlashes,
} from './feedHelpers.js';
import { parseRequestedPodcastKinds } from './podcastService.js';

const ORIGIN = 'https://archive.example.org';
const PRIMARY_SECRET = 'shared-feed-primary-secret-0123456789abcdef';
const PREVIOUS_SECRET = 'shared-feed-previous-secret-fedcba9876543210';

const BASE_SITE_CONFIG: KinloomSiteConfig = KinloomSiteConfigSchema.parse({
  site: {
    id: 'test-family',
    title: 'Test Family Archive',
    familyName: 'Test Family',
    gedcomSourceName: 'KINLOOM_TEST',
  },
  privacy: {
    livingCutoffYears: 101,
  },
});

const CALENDAR_ERRORS = createFeedTokenErrors('Calendar', {
  invalid: 'INVALID_CALENDAR_TOKEN',
  revoked: 'REVOKED_CALENDAR_TOKEN',
});

describe('feedHelpers pure utilities', () => {
  it('parses comma-separated enum filters with normalization, deduplication, and fallback', () => {
    const defaults = ['alpha', 'beta', 'gamma'] as const;
    expect(parseCommaSeparatedEnumFilter(null, defaults)).toEqual(defaults);
    expect(parseCommaSeparatedEnumFilter('', defaults)).toEqual(defaults);
    expect(parseCommaSeparatedEnumFilter('   ', defaults)).toEqual(defaults);
    expect(parseCommaSeparatedEnumFilter('unknown,nope', defaults)).toEqual(defaults);
    expect(parseCommaSeparatedEnumFilter(' BETA , alpha , beta , UNKNOWN ', defaults)).toEqual([
      'beta',
      'alpha',
    ]);
  });

  it('keeps parseRequestedCalendarCategories and parseRequestedPodcastKinds consistent', () => {
    expect(parseRequestedCalendarCategories(null)).toEqual(['birthday', 'anniversary', 'memorial']);
    expect(parseRequestedCalendarCategories('  ')).toEqual(['birthday', 'anniversary', 'memorial']);
    expect(parseRequestedCalendarCategories('invalid')).toEqual(['birthday', 'anniversary', 'memorial']);
    expect(parseRequestedCalendarCategories('MEMORIAL, birthday , memorial, unknown')).toEqual([
      'memorial',
      'birthday',
    ]);

    expect(parseRequestedPodcastKinds(null)).toEqual(['biography', 'family_story', 'memoir', 'documentary']);
    expect(parseRequestedPodcastKinds('')).toEqual(['biography', 'family_story', 'memoir', 'documentary']);
    expect(parseRequestedPodcastKinds('nope')).toEqual([
      'biography',
      'family_story',
      'memoir',
      'documentary',
    ]);
    expect(parseRequestedPodcastKinds('Documentary, BIOGRAPHY, documentary, bad')).toEqual([
      'documentary',
      'biography',
    ]);
  });

  it('strips trailing slashes and surrounding whitespace linearly', () => {
    expect(stripTrailingSlashes('https://archive.example.org')).toBe('https://archive.example.org');
    expect(stripTrailingSlashes('  https://archive.example.org///  ')).toBe('https://archive.example.org');
    expect(stripTrailingSlashes('///')).toBe('');
    expect(stripTrailingSlashes('   ')).toBe('');
  });

  it('resolves feed referenceYear from siteConfig.privacy.referenceYear before clock.currentYear()', () => {
    const clock = new FixedClock('2026-06-01T12:00:00.000Z');
    expect(resolveFeedReferenceYear(BASE_SITE_CONFIG, clock)).toBe(2026);

    const pinnedConfig = KinloomSiteConfigSchema.parse({
      ...BASE_SITE_CONFIG,
      privacy: {
        livingCutoffYears: 101,
        referenceYear: 2020,
      },
    });
    expect(resolveFeedReferenceYear(pinnedConfig, clock)).toBe(2020);
  });
});

describe('createFeedTokenLifecycle', () => {
  async function createSetup(options?: {
    readonly omitAtomicBump?: boolean;
    readonly previousSessionSecret?: string;
    readonly initialIso?: string;
  }) {
    const repo = createInMemoryArchiveRepository();
    await repo.upsertUser({
      email: 'relative@example.org',
      display_name: 'Alex Relative',
      role: 'editor',
      added_by: 'steward@example.org',
      added_at: '2026-01-02T00:00:00.000Z',
      last_login_at: null,
    });

    const repository: AccessControlStore = options?.omitAtomicBump
      ? {
          getUser: (email) => repo.getUser(email),
          listUsers: () => repo.listUsers(),
          upsertUser: (user) => repo.upsertUser(user),
          updateUserRole: (email, role) => repo.updateUserRole(email, role),
          deleteUser: (email) => repo.deleteUser(email),
          touchUserLogin: (email, atIso) => repo.touchUserLogin(email, atIso),
          getInvite: (token) => repo.getInvite(token),
          listInvites: () => repo.listInvites(),
          createInvite: (invite) => repo.createInvite(invite),
          recordInviteUse: (token, atIso) => repo.recordInviteUse(token, atIso),
          revokeInvite: (token, atIso) => repo.revokeInvite(token, atIso),
          insertMagicLink: (record) => repo.insertMagicLink(record),
          countRecentMagicLinks: (email, sinceIso) => repo.countRecentMagicLinks(email, sinceIso),
          consumeMagicLink: (tokenHash, nowIso) => repo.consumeMagicLink(tokenHash, nowIso),
          findActiveAgentTokenByHash: (tokenHash) => repo.findActiveAgentTokenByHash(tokenHash),
          listAgentTokens: () => repo.listAgentTokens(),
          createAgentToken: (record) => repo.createAgentToken(record),
          revokeAgentToken: (tokenId, atIso) => repo.revokeAgentToken(tokenId, atIso),
        }
      : repo;

    const clock = new FixedClock(options?.initialIso ?? '2026-06-01T12:00:00.000Z');
    const lifecycle = createFeedTokenLifecycle({
      repository,
      clock,
      sessionSecret: PRIMARY_SECRET,
      previousSessionSecret: options?.previousSessionSecret,
      signToken: signCalendarToken,
      verifyToken: verifyCalendarToken,
      getUserNonce: (user) => user.calendar_token_nonce,
      withUserNonce: (user, nonce) => ({ ...user, calendar_token_nonce: nonce }),
      tryBumpUserNonce: (store, email) =>
        typeof store.bumpUserCalendarTokenNonce === 'function'
          ? store.bumpUserCalendarTokenNonce(email)
          : undefined,
      errors: CALENDAR_ERRORS,
    });

    return { repo, repository, clock, lifecycle };
  }

  it('issues, verifies, and rotates tokens with email normalization and atomic nonce bump', async () => {
    const { lifecycle } = await createSetup();
    const token = await lifecycle.issueToken({
      email: '  RELATIVE@EXAMPLE.ORG  ',
      origin: ORIGIN,
    });

    const verified = await lifecycle.verifyToken({ token, expectedOrigin: ORIGIN });
    expect(verified).toEqual({ email: 'relative@example.org', nonce: 1 });

    const rotatedToken = await lifecycle.rotateToken({
      email: 'RELATIVE@EXAMPLE.ORG',
      origin: ORIGIN,
    });
    const verifiedRotated = await lifecycle.verifyToken({ token: rotatedToken, expectedOrigin: ORIGIN });
    expect(verifiedRotated).toEqual({ email: 'relative@example.org', nonce: 2 });

    await expect(lifecycle.verifyToken({ token, expectedOrigin: ORIGIN })).rejects.toMatchObject({
      status: 401,
      code: 'REVOKED_CALENDAR_TOKEN',
      message: CALENDAR_ERRORS.rotatedTokenMessage,
    });
  });

  it('falls back to getUser + upsertUser when atomic nonce bump is unavailable', async () => {
    const { repository, lifecycle } = await createSetup({ omitAtomicBump: true });
    const upsertSpy = vi.spyOn(repository, 'upsertUser');

    const rotatedToken = await lifecycle.rotateToken({
      email: 'relative@example.org',
      origin: ORIGIN,
    });
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(await lifecycle.verifyToken({ token: rotatedToken, expectedOrigin: ORIGIN })).toEqual({
      email: 'relative@example.org',
      nonce: 2,
    });

    await expect(
      lifecycle.rotateToken({ email: 'missing@example.org', origin: ORIGIN })
    ).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
  });

  it('rejects missing users on issue and atomic rotate', async () => {
    const { lifecycle } = await createSetup();
    await expect(
      lifecycle.issueToken({ email: 'missing@example.org', origin: ORIGIN })
    ).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    await expect(
      lifecycle.rotateToken({ email: 'missing@example.org', origin: ORIGIN })
    ).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
  });

  it('rejects malformed tokens, deleted users, and pre-account tokens', async () => {
    const { repo, lifecycle } = await createSetup();

    await expect(lifecycle.verifyToken({ token: 'bad-token', expectedOrigin: ORIGIN })).rejects.toMatchObject(
      {
        status: 401,
        code: 'INVALID_CALENDAR_TOKEN',
        message: CALENDAR_ERRORS.invalidTokenMessage,
      }
    );

    const token = await lifecycle.issueToken({ email: 'relative@example.org', origin: ORIGIN });

    // Re-create user with a later added_at timestamp (simulating delete + re-add)
    const preAccountToken = await signCalendarToken(
      {
        canonicalOrigin: ORIGIN,
        email: 'relative@example.org',
        nonce: 1,
        issuedAtUnix: Math.floor(Date.parse('2025-12-31T23:59:59.000Z') / 1000),
      },
      PRIMARY_SECRET
    );
    await expect(
      lifecycle.verifyToken({ token: preAccountToken, expectedOrigin: ORIGIN })
    ).rejects.toMatchObject({
      status: 401,
      code: 'REVOKED_CALENDAR_TOKEN',
      message: CALENDAR_ERRORS.preAccountTokenMessage,
    });

    // Non-finite added_at should not reject an otherwise valid token
    const existing = (await repo.getUser('relative@example.org')) as UserRecord;
    await repo.upsertUser({ ...existing, added_at: 'not-a-date' });
    expect(await lifecycle.verifyToken({ token, expectedOrigin: ORIGIN })).toEqual({
      email: 'relative@example.org',
      nonce: 1,
    });

    // Deleted user fails with missing-user revocation error
    await repo.deleteUser('relative@example.org');
    await expect(lifecycle.verifyToken({ token, expectedOrigin: ORIGIN })).rejects.toBeInstanceOf(
      KinloomHttpError
    );
    await expect(lifecycle.verifyToken({ token, expectedOrigin: ORIGIN })).rejects.toMatchObject({
      status: 401,
      code: 'REVOKED_CALENDAR_TOKEN',
      message: CALENDAR_ERRORS.missingUserMessage,
    });
  });

  it('verifies tokens signed with previousSessionSecret during secret rotation', async () => {
    const { lifecycle } = await createSetup({ previousSessionSecret: PREVIOUS_SECRET });
    const prevSignedToken = await signCalendarToken(
      {
        canonicalOrigin: ORIGIN,
        email: 'relative@example.org',
        nonce: 1,
        issuedAtUnix: Math.floor(Date.parse('2026-06-01T12:00:00.000Z') / 1000),
      },
      PREVIOUS_SECRET
    );

    expect(await lifecycle.verifyToken({ token: prevSignedToken, expectedOrigin: ORIGIN })).toEqual({
      email: 'relative@example.org',
      nonce: 1,
    });
  });
});

describe('createFeedRevisionCache', () => {
  function createMockRepository(options?: {
    readonly omitLoadByTypes?: boolean;
    readonly loadByTypesImpl?: (
      types: readonly NonKinshipEntityType[]
    ) => Promise<{ head_revision_id: RevisionId; entities: readonly StoredEntityRow[] }>;
    readonly loadSnapshotImpl?: () => Promise<{
      head_revision_id: RevisionId;
      entities: readonly StoredEntityRow[];
      kinship: readonly [];
    }>;
  }): EntityReadStore {
    const baseRepo = createInMemoryArchiveRepository();
    const store: EntityReadStore = {
      getHeadRevisionId: () => baseRepo.getHeadRevisionId(),
      getEntity: (t, id) => baseRepo.getEntity(t, id),
      getLivingPersonIds: () => baseRepo.getLivingPersonIds(),
      loadActiveSnapshot: options?.loadSnapshotImpl ?? (() => baseRepo.loadActiveSnapshot()),
    };
    if (!options?.omitLoadByTypes) {
      store.loadActiveEntitiesByTypes =
        options?.loadByTypesImpl ??
        ((types) =>
          baseRepo.loadActiveEntitiesByTypes
            ? baseRepo.loadActiveEntitiesByTypes(types)
            : baseRepo.loadActiveSnapshot());
    }
    return store;
  }

  it('uses loadActiveEntitiesByTypes when available and falls back to loadActiveSnapshot otherwise', async () => {
    const byTypesSpy = vi.fn(async () => ({
      head_revision_id: 3 as RevisionId,
      entities: [] as readonly StoredEntityRow[],
    }));
    const snapSpy = vi.fn(async () => ({
      head_revision_id: 4 as RevisionId,
      entities: [] as readonly StoredEntityRow[],
      kinship: [] as readonly [],
    }));

    const repoWithByTypes = createMockRepository({
      loadByTypesImpl: byTypesSpy,
      loadSnapshotImpl: snapSpy,
    });
    const res1 = await loadActiveFeedEntities(repoWithByTypes, ['person', 'event']);
    expect(res1.head_revision_id).toBe(3);
    expect(byTypesSpy).toHaveBeenCalledTimes(1);
    expect(snapSpy).not.toHaveBeenCalled();

    const repoFallback = createMockRepository({
      omitLoadByTypes: true,
      loadSnapshotImpl: snapSpy,
    });
    const res2 = await loadActiveFeedEntities(repoFallback, ['person', 'event']);
    expect(res2.head_revision_id).toBe(4);
    expect(snapSpy).toHaveBeenCalledTimes(1);
  });

  it('caches by (headRevisionId, referenceYear) and isolates concurrent cold loads without sharing Promises', async () => {
    const resolvers: Array<
      (value: { head_revision_id: RevisionId; entities: readonly StoredEntityRow[] }) => void
    > = [];
    const loadByTypesSpy = vi.fn(
      () =>
        new Promise<{ head_revision_id: RevisionId; entities: readonly StoredEntityRow[] }>((resolve) => {
          resolvers.push(resolve);
        })
    );
    const loadExtraSpy = vi.fn(async (origin: string) => `extra:${origin}`);

    const cache = createFeedRevisionCache<string, string, string>({
      repository: createMockRepository({ loadByTypesImpl: loadByTypesSpy }),
      entityTypes: ['person', 'narrative'],
      loadExtra: loadExtraSpy,
      buildData: ({ referenceYear, extra }) => `${referenceYear}:${extra}`,
    });

    const p1 = cache.load(1 as RevisionId, 2026, ORIGIN);
    const p2 = cache.load(1 as RevisionId, 2026, ORIGIN);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);
    expect(loadExtraSpy).toHaveBeenCalledTimes(2);

    // Resolving Request 2 before Request 1 completes Request 2 independently without awaiting Request 1.
    resolvers[1]?.({ head_revision_id: 1 as RevisionId, entities: [] });
    const r2 = await p2;
    expect(r2).toEqual({ headRevisionId: 1, referenceYear: 2026, data: `2026:extra:${ORIGIN}` });

    resolvers[0]?.({ head_revision_id: 1 as RevisionId, entities: [] });
    const r1 = await p1;
    expect(r1).toEqual({ headRevisionId: 1, referenceYear: 2026, data: `2026:extra:${ORIGIN}` });

    // Subsequent call with same (headRevisionId, referenceYear) hits synchronous value cache.
    const r3 = await cache.load(1 as RevisionId, 2026, ORIGIN);
    expect(r3).toBe(r1);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);

    // Different referenceYear triggers a fresh load.
    const p4 = cache.load(1 as RevisionId, 2020, ORIGIN);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(3);
    resolvers[2]?.({ head_revision_id: 1 as RevisionId, entities: [] });
    const r4 = await p4;
    expect(r4).toEqual({ headRevisionId: 1, referenceYear: 2020, data: `2020:extra:${ORIGIN}` });
  });

  it('isolates a rejecting cold load from concurrent and subsequent loads', async () => {
    const resolvers: Array<
      (value: { head_revision_id: RevisionId; entities: readonly StoredEntityRow[] }) => void
    > = [];
    const rejectors: Array<(err: Error) => void> = [];
    const loadByTypesSpy = vi.fn(
      () =>
        new Promise<{ head_revision_id: RevisionId; entities: readonly StoredEntityRow[] }>(
          (resolve, reject) => {
            resolvers.push(resolve);
            rejectors.push(reject);
          }
        )
    );

    const cache = createFeedRevisionCache<number>({
      repository: createMockRepository({ loadByTypesImpl: loadByTypesSpy }),
      entityTypes: ['person', 'event'],
      buildData: ({ referenceYear }) => referenceYear,
    });

    const p1 = cache.load(1 as RevisionId, 2026);
    const p2 = cache.load(1 as RevisionId, 2026);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);

    // Reject Request 1 (simulating a cross-request error); Request 2 still resolves cleanly.
    rejectors[0]?.(new Error('transient storage error'));
    await expect(p1).rejects.toThrow('transient storage error');

    resolvers[1]?.({ head_revision_id: 1 as RevisionId, entities: [] });
    const r2 = await p2;
    expect(r2.headRevisionId).toBe(1);

    // Subsequent warm call reuses the cached value without reloading.
    const r3 = await cache.load(1 as RevisionId, 2026);
    expect(r3).toBe(r2);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);
  });

  it('prevents a stale slower load from overwriting a newer cached revision', async () => {
    const resolvers: Array<
      (value: { head_revision_id: RevisionId; entities: readonly StoredEntityRow[] }) => void
    > = [];
    const loadByTypesSpy = vi.fn(
      () =>
        new Promise<{ head_revision_id: RevisionId; entities: readonly StoredEntityRow[] }>((resolve) => {
          resolvers.push(resolve);
        })
    );

    const cache = createFeedRevisionCache<number>({
      repository: createMockRepository({ loadByTypesImpl: loadByTypesSpy }),
      entityTypes: ['person', 'event'],
      buildData: ({ referenceYear }) => referenceYear,
    });

    const staleLoad = cache.load(2 as RevisionId, 2026);
    const newerLoad = cache.load(5 as RevisionId, 2026);

    // Newer revision resolves first
    resolvers[1]?.({ head_revision_id: 5 as RevisionId, entities: [] });
    const newerResult = await newerLoad;
    expect(newerResult.headRevisionId).toBe(5);

    // Stale revision resolves second; must NOT overwrite cached revision 5
    resolvers[0]?.({ head_revision_id: 2 as RevisionId, entities: [] });
    await staleLoad;

    const cachedHit = await cache.load(5 as RevisionId, 2026);
    expect(cachedHit).toBe(newerResult);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);
  });

  it('cleans up in-flight tracking when the loader or loadExtra throws synchronously', async () => {
    let shouldThrow = true;
    const loadByTypesSpy = vi.fn(() => {
      if (shouldThrow) {
        throw new Error('sync loader boom');
      }
      return Promise.resolve({
        head_revision_id: 7 as RevisionId,
        entities: [] as readonly StoredEntityRow[],
      });
    });
    const cache = createFeedRevisionCache<number>({
      repository: createMockRepository({ loadByTypesImpl: loadByTypesSpy }),
      entityTypes: ['person', 'event'],
      buildData: ({ referenceYear }) => referenceYear,
    });

    await expect(cache.load(7 as RevisionId, 2026)).rejects.toThrow('sync loader boom');
    shouldThrow = false;
    const recovered = await cache.load(7 as RevisionId, 2026);
    expect(recovered.headRevisionId).toBe(7);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);

    let extraShouldThrow = true;
    const extraCache = createFeedRevisionCache<string, string, string>({
      repository: createMockRepository({
        loadByTypesImpl: () => Promise.resolve({ head_revision_id: 8 as RevisionId, entities: [] }),
      }),
      entityTypes: ['person', 'narrative'],
      loadExtra: (origin) => {
        if (extraShouldThrow) {
          throw new Error('sync extra boom');
        }
        return Promise.resolve(`ok:${origin}`);
      },
      buildData: ({ extra }) => extra,
    });

    await expect(extraCache.load(8 as RevisionId, 2026, ORIGIN)).rejects.toThrow('sync extra boom');
    extraShouldThrow = false;
    const recoveredExtra = await extraCache.load(8 as RevisionId, 2026, ORIGIN);
    expect(recoveredExtra.data).toBe(`ok:${ORIGIN}`);
  });

  it('bypasses cache reads and writes when headRevisionId <= 0', async () => {
    let callCount = 0;
    const loadByTypesSpy = vi.fn(async () => {
      callCount += 1;
      return {
        head_revision_id: 0 as RevisionId,
        entities: [] as readonly StoredEntityRow[],
      };
    });
    const cache = createFeedRevisionCache<number>({
      repository: createMockRepository({ loadByTypesImpl: loadByTypesSpy }),
      entityTypes: ['person', 'narrative'],
      buildData: () => callCount,
    });

    const first = await cache.load(0 as RevisionId, 2026);
    const second = await cache.load(0 as RevisionId, 2026);
    const negative = await cache.load(-1 as RevisionId, 2026);

    expect(first.data).toBe(1);
    expect(second.data).toBe(2);
    expect(negative.data).toBe(3);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(3);
  });
});

describe('assertFeedReadAccess', () => {
  it('allows anonymous access in public mode and treats whitespace-only tokens as absent', async () => {
    const verifyToken = vi.fn(async () => ({ email: 'relative@example.org', nonce: 1 }));

    const noToken = await assertFeedReadAccess({
      mode: 'public',
      origin: ORIGIN,
      token: null,
      authenticatedUserEmail: null,
      feedLabel: 'calendar',
      resourceLabel: 'calendars',
      verifyToken,
    });
    expect(noToken).toEqual({ verifiedToken: null, isPrivateCache: false });

    const whitespaceToken = await assertFeedReadAccess({
      mode: 'public',
      origin: ORIGIN,
      token: '   \t\n  ',
      authenticatedUserEmail: null,
      feedLabel: 'podcast',
      resourceLabel: 'podcasts',
      verifyToken,
    });
    expect(whitespaceToken).toEqual({ verifiedToken: null, isPrivateCache: false });
    expect(verifyToken).not.toHaveBeenCalled();
  });

  it('verifies non-empty tokens in public mode, trims verifiedToken, sets isPrivateCache, and propagates 401 on invalid tokens', async () => {
    const verifyToken = vi.fn(async () => ({ email: 'relative@example.org', nonce: 1 }));

    const validResult = await assertFeedReadAccess({
      mode: 'public',
      origin: ORIGIN,
      token: '  v2.valid-token  ',
      authenticatedUserEmail: null,
      feedLabel: 'podcast',
      resourceLabel: 'podcasts',
      verifyToken,
    });
    expect(verifyToken).toHaveBeenCalledWith({
      token: '  v2.valid-token  ',
      expectedOrigin: ORIGIN,
    });
    expect(validResult).toEqual({ verifiedToken: 'v2.valid-token', isPrivateCache: true });

    const rejectingVerify = vi.fn(async () => {
      throw new KinloomHttpError(401, 'INVALID_PODCAST_TOKEN', 'Podcast feed token is invalid or malformed.');
    });
    await expect(
      assertFeedReadAccess({
        mode: 'public',
        origin: ORIGIN,
        token: 'bad-token',
        authenticatedUserEmail: null,
        feedLabel: 'podcast',
        resourceLabel: 'podcasts',
        verifyToken: rejectingVerify,
      })
    ).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_PODCAST_TOKEN',
    });
  });

  it('sets isPrivateCache for signed-in users in public mode without requiring a token', async () => {
    const verifyToken = vi.fn(async () => ({ email: 'relative@example.org', nonce: 1 }));

    const result = await assertFeedReadAccess({
      mode: 'public',
      origin: ORIGIN,
      token: null,
      authenticatedUserEmail: 'relative@example.org',
      feedLabel: 'calendar',
      resourceLabel: 'calendars',
      verifyToken,
    });
    expect(result).toEqual({ verifiedToken: null, isPrivateCache: true });
    expect(verifyToken).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated and whitespace-only token requests in private mode with exact per-resource error message', async () => {
    const verifyToken = vi.fn(async () => ({ email: 'relative@example.org', nonce: 1 }));

    await expect(
      assertFeedReadAccess({
        mode: 'private',
        origin: ORIGIN,
        token: null,
        authenticatedUserEmail: null,
        feedLabel: 'calendar',
        resourceLabel: 'calendars',
        verifyToken,
      })
    ).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Authentication or a valid calendar feed token is required for private archive calendars.',
    });

    await expect(
      assertFeedReadAccess({
        mode: 'private',
        origin: ORIGIN,
        token: '   ',
        authenticatedUserEmail: null,
        feedLabel: 'podcast',
        resourceLabel: 'podcast artwork',
        verifyToken,
      })
    ).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
      message:
        'Authentication or a valid podcast feed token is required for private archive podcast artwork.',
    });
    expect(verifyToken).not.toHaveBeenCalled();
  });

  it('allows private mode access via signed-in session or verified token', async () => {
    const verifyToken = vi.fn(async () => ({ email: 'relative@example.org', nonce: 1 }));

    const sessionResult = await assertFeedReadAccess({
      mode: 'private',
      origin: ORIGIN,
      token: null,
      authenticatedUserEmail: 'relative@example.org',
      feedLabel: 'podcast',
      resourceLabel: 'audio',
      verifyToken,
    });
    expect(sessionResult).toEqual({ verifiedToken: null, isPrivateCache: true });
    expect(verifyToken).not.toHaveBeenCalled();

    const tokenResult = await assertFeedReadAccess({
      mode: 'private',
      origin: ORIGIN,
      token: 'v2.private-token',
      authenticatedUserEmail: null,
      feedLabel: 'podcast',
      resourceLabel: 'podcasts',
      verifyToken,
    });
    expect(tokenResult).toEqual({ verifiedToken: 'v2.private-token', isPrivateCache: true });
    expect(verifyToken).toHaveBeenCalledTimes(1);
  });
});

describe('checkFeedNotModified', () => {
  it('returns not_modified result when If-None-Match matches the ETag and null otherwise', () => {
    const etag = 'W/"cal-v2-r7-public-anniversary.birthday.memorial-2026"';

    expect(
      checkFeedNotModified({
        ifNoneMatch: etag,
        etag,
        headRevisionId: 7 as RevisionId,
        isPrivateCache: false,
      })
    ).toEqual({
      status: 'not_modified',
      etag,
      headRevisionId: 7,
      isPrivateCache: false,
    });

    expect(
      checkFeedNotModified({
        ifNoneMatch: `"other", ${etag}`,
        etag,
        headRevisionId: 7 as RevisionId,
        isPrivateCache: true,
      })
    ).toEqual({
      status: 'not_modified',
      etag,
      headRevisionId: 7,
      isPrivateCache: true,
    });

    expect(
      checkFeedNotModified({
        ifNoneMatch: 'W/"cal-v2-r6-public-anniversary.birthday.memorial-2026"',
        etag,
        headRevisionId: 7 as RevisionId,
        isPrivateCache: false,
      })
    ).toBeNull();

    expect(
      checkFeedNotModified({
        ifNoneMatch: null,
        etag,
        headRevisionId: 7 as RevisionId,
        isPrivateCache: false,
      })
    ).toBeNull();
  });
});
