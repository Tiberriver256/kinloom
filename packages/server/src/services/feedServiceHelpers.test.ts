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
  createFeedRevisionCache,
  createFeedTokenErrors,
  createFeedTokenLifecycle,
  DEFAULT_MAX_IN_FLIGHT_FEED_LOADS,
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

  it('caches by (headRevisionId, referenceYear) and coalesces concurrent in-flight loads', async () => {
    let resolveLoad:
      | ((value: { head_revision_id: RevisionId; entities: readonly StoredEntityRow[] }) => void)
      | undefined;
    const loadByTypesSpy = vi.fn(
      () =>
        new Promise<{ head_revision_id: RevisionId; entities: readonly StoredEntityRow[] }>((resolve) => {
          resolveLoad = resolve;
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
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);
    expect(loadExtraSpy).toHaveBeenCalledTimes(1);

    resolveLoad?.({ head_revision_id: 1 as RevisionId, entities: [] });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ headRevisionId: 1, referenceYear: 2026, data: `2026:extra:${ORIGIN}` });
    expect(r2).toBe(r1);

    // Subsequent call with same (headRevisionId, referenceYear) hits cache
    const r3 = await cache.load(1 as RevisionId, 2026, ORIGIN);
    expect(r3).toBe(r1);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);

    // Different referenceYear triggers a fresh load
    const p4 = cache.load(1 as RevisionId, 2020, ORIGIN);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);
    resolveLoad?.({ head_revision_id: 1 as RevisionId, entities: [] });
    const r4 = await p4;
    expect(r4).toEqual({ headRevisionId: 1, referenceYear: 2020, data: `2020:extra:${ORIGIN}` });
  });

  it('caps in-flight tracking at 8 entries and cleans up settled promises on resolve and reject', async () => {
    expect(DEFAULT_MAX_IN_FLIGHT_FEED_LOADS).toBe(8);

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

    // Fill 8 distinct in-flight keys
    const inFlight: Promise<unknown>[] = [];
    for (let i = 1; i <= 8; i += 1) {
      inFlight.push(cache.load(i as RevisionId, 2026));
    }
    expect(loadByTypesSpy).toHaveBeenCalledTimes(8);

    // 9th distinct key is NOT stored in the in-flight map (cap = 8), so a duplicate call for key 9 starts a new load
    const p9a = cache.load(9 as RevisionId, 2026);
    const p9b = cache.load(9 as RevisionId, 2026);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(10);

    // Reject first load and verify cleanup allows a retry to run cleanly
    rejectors[0]?.(new Error('transient storage error'));
    await expect(inFlight[0]).rejects.toThrow('transient storage error');

    // Resolve remaining loads
    for (let i = 1; i < resolvers.length; i += 1) {
      resolvers[i]?.({ head_revision_id: (i + 1) as RevisionId, entities: [] });
    }
    await Promise.all([...inFlight.slice(1), p9a, p9b]);

    // After cleanup, key 1 can be loaded again without returning the rejected promise
    const retryPromise = cache.load(1 as RevisionId, 2026);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(11);
    resolvers[resolvers.length - 1]?.({ head_revision_id: 1 as RevisionId, entities: [] });
    const retryResult = await retryPromise;
    expect(retryResult.headRevisionId).toBe(1);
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
});
