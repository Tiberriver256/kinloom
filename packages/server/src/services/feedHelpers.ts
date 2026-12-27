/**
 * Shared helpers for tokenized server feeds (calendar ICS and podcast RSS):
 * pure query/origin/reference-year utilities, token issuance/rotation/revocation lifecycle,
 * and synchronous revision value caching.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered contract):
 * - {@link loadActiveFeedEntities} and {@link createFeedRevisionCache} read raw, unfiltered
 *   active entity rows via `EntityReadStore.loadActiveEntitiesByTypes` (falling back to
 *   `loadActiveSnapshot`). Callers MUST apply fail-closed living-person filtering inside
 *   `buildData` before any derived records are cached or returned.
 */

import type {
  AccessControlStore,
  Clock,
  EntityReadStore,
  KinloomSiteConfig,
  NonKinshipEntityType,
  RevisionId,
  StoredEntityRow,
  UserRecord,
} from '@kinloom/core';
import { matchesIfNoneMatch } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import type { FeedTokenCodec } from './feedToken.js';

export function parseCommaSeparatedEnumFilter<T extends string>(
  raw: string | null,
  defaults: readonly T[],
  validSet: ReadonlySet<string> = new Set<string>(defaults)
): readonly T[] {
  if (!raw || raw.trim().length === 0) {
    return defaults;
  }
  const parsed: T[] = [];
  for (const part of raw.split(',')) {
    const normalized = part.trim().toLowerCase();
    if (validSet.has(normalized)) {
      const value = normalized as T;
      if (!parsed.includes(value)) {
        parsed.push(value);
      }
    }
  }
  return parsed.length > 0 ? parsed : defaults;
}

export function stripTrailingSlashes(value: string): string {
  const trimmed = value.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return trimmed.slice(0, end);
}

export function resolveFeedReferenceYear(siteConfig: KinloomSiteConfig, clock: Clock): number {
  return siteConfig.privacy.referenceYear ?? clock.currentYear();
}

export interface FeedTokenLifecycleErrors {
  readonly invalidTokenCode: string;
  readonly invalidTokenMessage: string;
  readonly revokedTokenCode: string;
  readonly missingUserMessage: string;
  readonly rotatedTokenMessage: string;
  readonly preAccountTokenMessage: string;
}

export function createFeedTokenErrors(
  label: string,
  codes: { readonly invalid: string; readonly revoked: string }
): FeedTokenLifecycleErrors {
  return {
    invalidTokenCode: codes.invalid,
    invalidTokenMessage: `${label} feed token is invalid or malformed.`,
    revokedTokenCode: codes.revoked,
    missingUserMessage: `${label} feed token is no longer valid because the user account does not exist.`,
    rotatedTokenMessage: `${label} feed token has been rotated and is no longer valid.`,
    preAccountTokenMessage: `${label} feed token was issued prior to the current user account.`,
  };
}

export interface FeedTokenLifecycleConfig<TPurpose extends string = string> {
  readonly repository: AccessControlStore;
  readonly clock: Clock;
  readonly sessionSecret: string;
  readonly previousSessionSecret?: string | undefined;
  readonly signToken: FeedTokenCodec<TPurpose>['sign'];
  readonly verifyToken: FeedTokenCodec<TPurpose>['verify'];
  readonly getUserNonce: (user: UserRecord) => number | undefined;
  readonly withUserNonce: (user: UserRecord, nonce: number) => UserRecord;
  readonly tryBumpUserNonce: (
    repository: AccessControlStore,
    normalizedEmail: string
  ) => Promise<number | null> | undefined;
  readonly errors: FeedTokenLifecycleErrors;
}

export interface FeedTokenLifecycle {
  issueToken(params: { readonly email: string; readonly origin: string }): Promise<string>;
  rotateToken(params: { readonly email: string; readonly origin: string }): Promise<string>;
  verifyToken(params: {
    readonly token: string;
    readonly expectedOrigin: string;
  }): Promise<{ readonly email: string; readonly nonce: number }>;
}

export function createFeedTokenLifecycle<TPurpose extends string>(
  config: FeedTokenLifecycleConfig<TPurpose>
): FeedTokenLifecycle {
  const {
    repository,
    clock,
    sessionSecret,
    previousSessionSecret,
    signToken,
    verifyToken: verifyCodecToken,
    getUserNonce,
    withUserNonce,
    tryBumpUserNonce,
    errors,
  } = config;

  return {
    async issueToken(params): Promise<string> {
      const normalizedEmail = params.email.trim().toLowerCase();
      const user = await repository.getUser(normalizedEmail);
      if (!user) {
        throw new KinloomHttpError(401, 'UNAUTHORIZED', 'Signed-in user account was not found.');
      }
      const nonce = getUserNonce(user) ?? 1;
      const nowUnixSeconds = Math.floor(clock.now().getTime() / 1000);
      return signToken(
        { canonicalOrigin: params.origin, email: user.email, nonce, issuedAtUnix: nowUnixSeconds },
        sessionSecret
      );
    },

    async rotateToken(params): Promise<string> {
      const normalizedEmail = params.email.trim().toLowerCase();
      let nextNonce: number | null = null;
      const atomicBump = tryBumpUserNonce(repository, normalizedEmail);
      if (atomicBump !== undefined) {
        nextNonce = await atomicBump;
      } else {
        const existing = await repository.getUser(normalizedEmail);
        if (existing) {
          nextNonce = (getUserNonce(existing) ?? 1) + 1;
          await repository.upsertUser(withUserNonce(existing, nextNonce));
        }
      }
      if (nextNonce === null) {
        throw new KinloomHttpError(401, 'UNAUTHORIZED', 'Signed-in user account was not found.');
      }
      const nowUnixSeconds = Math.floor(clock.now().getTime() / 1000);
      return signToken(
        {
          canonicalOrigin: params.origin,
          email: normalizedEmail,
          nonce: nextNonce,
          issuedAtUnix: nowUnixSeconds,
        },
        sessionSecret
      );
    },

    async verifyToken(params): Promise<{ readonly email: string; readonly nonce: number }> {
      const nowUnixSeconds = Math.floor(clock.now().getTime() / 1000);
      const verified = await verifyCodecToken({
        token: params.token,
        expectedOrigin: params.expectedOrigin,
        primarySecret: sessionSecret,
        previousSecret: previousSessionSecret,
        nowUnixSeconds,
      });
      if (!verified.ok) {
        throw new KinloomHttpError(401, errors.invalidTokenCode, errors.invalidTokenMessage);
      }
      const user = await repository.getUser(verified.claims.email);
      if (!user) {
        throw new KinloomHttpError(401, errors.revokedTokenCode, errors.missingUserMessage);
      }
      const expectedNonce = getUserNonce(user) ?? 1;
      if (verified.claims.nonce !== expectedNonce) {
        throw new KinloomHttpError(401, errors.revokedTokenCode, errors.rotatedTokenMessage);
      }
      const addedAtMs = Date.parse(user.added_at);
      if (Number.isFinite(addedAtMs) && verified.claims.issuedAtUnix < Math.floor(addedAtMs / 1000)) {
        throw new KinloomHttpError(401, errors.revokedTokenCode, errors.preAccountTokenMessage);
      }
      return { email: user.email, nonce: expectedNonce };
    },
  };
}

export type ConditionalFeedResult =
  | {
      readonly status: 'not_modified';
      readonly etag: string;
      readonly headRevisionId: RevisionId;
      readonly isPrivateCache: boolean;
    }
  | {
      readonly status: 'ok';
      readonly etag: string;
      readonly headRevisionId: RevisionId;
      readonly body: string;
      readonly isPrivateCache: boolean;
    };

export type FeedNotModifiedResult = Extract<ConditionalFeedResult, { readonly status: 'not_modified' }>;

export interface FeedReadAccessResult {
  readonly verifiedToken: string | null;
  readonly isPrivateCache: boolean;
}

export async function assertFeedReadAccess(params: {
  readonly mode: 'public' | 'private';
  readonly origin: string;
  readonly token: string | null;
  readonly authenticatedUserEmail: string | null;
  readonly feedLabel: string;
  readonly resourceLabel: string;
  readonly verifyToken: (input: {
    readonly token: string;
    readonly expectedOrigin: string;
  }) => Promise<unknown>;
}): Promise<FeedReadAccessResult> {
  let isAuthenticatedUser = params.authenticatedUserEmail !== null;
  let verifiedToken: string | null = null;

  if (params.token !== null && params.token.trim().length > 0) {
    await params.verifyToken({
      token: params.token,
      expectedOrigin: params.origin,
    });
    verifiedToken = params.token.trim();
    isAuthenticatedUser = true;
  } else if (params.mode === 'private' && !isAuthenticatedUser) {
    throw new KinloomHttpError(
      401,
      'UNAUTHORIZED',
      `Authentication or a valid ${params.feedLabel} feed token is required for private archive ${params.resourceLabel}.`
    );
  }

  return {
    verifiedToken,
    isPrivateCache: params.mode === 'private' || isAuthenticatedUser,
  };
}

export function checkFeedNotModified(params: {
  readonly ifNoneMatch: string | null;
  readonly etag: string;
  readonly headRevisionId: RevisionId;
  readonly isPrivateCache: boolean;
}): FeedNotModifiedResult | null {
  if (!matchesIfNoneMatch(params.ifNoneMatch, params.etag)) {
    return null;
  }
  return {
    status: 'not_modified',
    etag: params.etag,
    headRevisionId: params.headRevisionId,
    isPrivateCache: params.isPrivateCache,
  };
}

export interface CachedFeedRevisionData<TData> {
  readonly headRevisionId: RevisionId;
  readonly referenceYear: number;
  readonly data: TData;
}

export interface LoadedActiveFeedEntities {
  readonly head_revision_id: RevisionId;
  readonly entities: readonly StoredEntityRow[];
}

export interface FeedRevisionCacheConfig<TData, TContext = undefined, TExtra = undefined> {
  readonly repository: EntityReadStore;
  readonly entityTypes: readonly NonKinshipEntityType[];
  readonly loadExtra?: ((context: TContext) => Promise<TExtra>) | undefined;
  readonly buildData: (params: {
    readonly entities: readonly StoredEntityRow[];
    readonly referenceYear: number;
    readonly extra: TExtra;
  }) => TData | Promise<TData>;
}

export interface FeedRevisionCache<TData, TContext = undefined> {
  load(
    headRevisionId: RevisionId,
    referenceYear: number,
    ...args: TContext extends undefined ? [] : [context: TContext]
  ): Promise<CachedFeedRevisionData<TData>>;
}

export function loadActiveFeedEntities(
  repository: EntityReadStore,
  entityTypes: readonly NonKinshipEntityType[]
): Promise<LoadedActiveFeedEntities> {
  return typeof repository.loadActiveEntitiesByTypes === 'function'
    ? repository.loadActiveEntitiesByTypes(entityTypes)
    : repository.loadActiveSnapshot();
}

export function createFeedRevisionCache<TData, TContext = undefined, TExtra = undefined>(
  config: FeedRevisionCacheConfig<TData, TContext, TExtra>
): FeedRevisionCache<TData, TContext> {
  let cachedEntry: CachedFeedRevisionData<TData> | null = null;

  return {
    async load(
      headRevisionId: RevisionId,
      referenceYear: number,
      ...args: TContext extends undefined ? [] : [context: TContext]
    ): Promise<CachedFeedRevisionData<TData>> {
      const canUseCache = Number.isFinite(headRevisionId) && headRevisionId > 0;
      if (
        canUseCache &&
        cachedEntry !== null &&
        cachedEntry.headRevisionId === headRevisionId &&
        cachedEntry.referenceYear === referenceYear
      ) {
        return cachedEntry;
      }
      // Execute independently per request; never share I/O Promises across requests (Cloudflare Error 1101).
      const context = args[0] as TContext;
      const entitiesPromise = loadActiveFeedEntities(config.repository, config.entityTypes);
      let loaded: LoadedActiveFeedEntities;
      let extra: TExtra;
      if (config.loadExtra) {
        let extraPromise: Promise<TExtra>;
        try {
          extraPromise = config.loadExtra(context);
        } catch (err) {
          entitiesPromise.catch(() => undefined);
          throw err;
        }
        [loaded, extra] = await Promise.all([entitiesPromise, extraPromise]);
      } else {
        loaded = await entitiesPromise;
        extra = undefined as TExtra;
      }
      const entry: CachedFeedRevisionData<TData> = {
        headRevisionId: loaded.head_revision_id,
        referenceYear,
        data: await config.buildData({ entities: loaded.entities, referenceYear, extra }),
      };
      if (
        Number.isFinite(entry.headRevisionId) &&
        entry.headRevisionId > 0 &&
        (cachedEntry === null || entry.headRevisionId >= cachedEntry.headRevisionId)
      ) {
        cachedEntry = entry;
      }
      return entry;
    },
  };
}
