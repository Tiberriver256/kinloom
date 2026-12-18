/**
 * Built-in tokenized ICS calendar feed service with fail-closed living-person privacy,
 * per-user nonce revocation, and revision-aware ETag caching.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered contract):
 * - Reads raw `person` and `event` rows via `EntityReadStore.loadActiveEntitiesByTypes`
 *   (falling back to `loadActiveSnapshot` when omitted) so {@link extractCalendarMilestones}
 *   has complete living-person name lists for {@link resolveEffectiveLiving} and living-name
 *   title/summary scanning before redaction.
 * - Strictly excludes all living people and all events involving or naming a living relative
 *   in BOTH `public` and `private` modes (consistent with `AGENTS.md` and `applyPrivacyFilter`,
 *   which strips living exact birth dates even in private mode).
 */

import {
  type AccessControlStore,
  CALENDAR_MILESTONE_CATEGORIES,
  type CalendarMilestone,
  type CalendarMilestoneCategory,
  type CalendarTokenResponse,
  type Clock,
  type EntityReadStore,
  extractCalendarMilestones,
  extractCollectionsFromEntityRows,
  type KinloomSiteConfig,
  type NonKinshipEntityType,
  type RevisionId,
  type RevisionLogStore,
  serializeMilestonesToIcs,
} from '@kinloom/core';
import { matchesIfNoneMatch } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import { signCalendarToken, verifyCalendarToken } from './calendarToken.js';

export interface CalendarServiceDeps {
  readonly repository: EntityReadStore & RevisionLogStore & AccessControlStore;
  readonly clock: Clock;
  readonly siteConfig: KinloomSiteConfig;
  readonly sessionSecret: string;
  readonly previousSessionSecret?: string | undefined;
  readonly mode: 'public' | 'private';
}

export type CalendarFeedResult =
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

const VALID_CATEGORY_SET = new Set<string>(CALENDAR_MILESTONE_CATEGORIES);
const CALENDAR_ENTITY_TYPES: readonly NonKinshipEntityType[] = ['person', 'event'];
const MAX_IN_FLIGHT_CALENDAR_LOADS = 8;

interface CachedCalendarArchiveData {
  readonly headRevisionId: RevisionId;
  readonly referenceYear: number;
  readonly milestones: readonly CalendarMilestone[];
}

export function parseRequestedCalendarCategories(raw: string | null): readonly CalendarMilestoneCategory[] {
  if (!raw || raw.trim().length === 0) {
    return CALENDAR_MILESTONE_CATEGORIES;
  }
  const parsed: CalendarMilestoneCategory[] = [];
  for (const part of raw.split(',')) {
    const normalized = part.trim().toLowerCase();
    if (VALID_CATEGORY_SET.has(normalized)) {
      const cat = normalized as CalendarMilestoneCategory;
      if (!parsed.includes(cat)) {
        parsed.push(cat);
      }
    }
  }
  return parsed.length > 0 ? parsed : CALENDAR_MILESTONE_CATEGORIES;
}

function stripTrailingSlashes(value: string): string {
  const trimmed = value.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return trimmed.slice(0, end);
}

function buildCalendarUrls(origin: string, token: string): { feedUrl: string; webcalUrl: string } {
  const cleanOrigin = stripTrailingSlashes(origin);
  const feedUrl = `${cleanOrigin}/api/calendar/milestones.ics?token=${encodeURIComponent(token)}`;
  const webcalUrl = feedUrl.replace(/^https?:\/\//i, 'webcal://');
  return { feedUrl, webcalUrl };
}

export class CalendarService {
  private readonly repository: EntityReadStore & RevisionLogStore & AccessControlStore;
  private readonly clock: Clock;
  private readonly siteConfig: KinloomSiteConfig;
  private readonly sessionSecret: string;
  private readonly previousSessionSecret: string | undefined;
  private readonly mode: 'public' | 'private';
  private milestoneCache: CachedCalendarArchiveData | null = null;
  private readonly inFlightMilestoneLoads = new Map<string, Promise<CachedCalendarArchiveData>>();

  constructor(deps: CalendarServiceDeps) {
    this.repository = deps.repository;
    this.clock = deps.clock;
    this.siteConfig = deps.siteConfig;
    this.sessionSecret = deps.sessionSecret;
    this.previousSessionSecret = deps.previousSessionSecret;
    this.mode = deps.mode;
  }

  async getCalendarToken(params: {
    readonly email: string;
    readonly origin: string;
  }): Promise<CalendarTokenResponse> {
    const normalizedEmail = params.email.trim().toLowerCase();
    const user = await this.repository.getUser(normalizedEmail);
    if (!user) {
      throw new KinloomHttpError(401, 'UNAUTHORIZED', 'Signed-in user account was not found.');
    }

    const nonce = user.calendar_token_nonce ?? 1;
    const nowUnixSeconds = Math.floor(this.clock.now().getTime() / 1000);
    const token = await signCalendarToken(
      {
        canonicalOrigin: params.origin,
        email: user.email,
        nonce,
        issuedAtUnix: nowUnixSeconds,
      },
      this.sessionSecret
    );
    const { feedUrl, webcalUrl } = buildCalendarUrls(params.origin, token);

    return {
      token,
      feed_url: feedUrl,
      webcal_url: webcalUrl,
      archive_mode: this.mode,
    };
  }

  async rotateCalendarToken(params: {
    readonly email: string;
    readonly origin: string;
  }): Promise<CalendarTokenResponse> {
    const normalizedEmail = params.email.trim().toLowerCase();
    let nextNonce: number | null = null;

    if (typeof this.repository.bumpUserCalendarTokenNonce === 'function') {
      nextNonce = await this.repository.bumpUserCalendarTokenNonce(normalizedEmail);
    } else {
      const existing = await this.repository.getUser(normalizedEmail);
      if (existing) {
        nextNonce = (existing.calendar_token_nonce ?? 1) + 1;
        await this.repository.upsertUser({
          ...existing,
          calendar_token_nonce: nextNonce,
        });
      }
    }

    if (nextNonce === null) {
      throw new KinloomHttpError(401, 'UNAUTHORIZED', 'Signed-in user account was not found.');
    }

    const nowUnixSeconds = Math.floor(this.clock.now().getTime() / 1000);
    const token = await signCalendarToken(
      {
        canonicalOrigin: params.origin,
        email: normalizedEmail,
        nonce: nextNonce,
        issuedAtUnix: nowUnixSeconds,
      },
      this.sessionSecret
    );
    const { feedUrl, webcalUrl } = buildCalendarUrls(params.origin, token);

    return {
      token,
      feed_url: feedUrl,
      webcal_url: webcalUrl,
      archive_mode: this.mode,
    };
  }

  async verifyFeedToken(params: {
    readonly token: string;
    readonly expectedOrigin: string;
  }): Promise<{ readonly email: string; readonly nonce: number }> {
    const nowUnixSeconds = Math.floor(this.clock.now().getTime() / 1000);
    const verified = await verifyCalendarToken({
      token: params.token,
      expectedOrigin: params.expectedOrigin,
      primarySecret: this.sessionSecret,
      previousSecret: this.previousSessionSecret,
      nowUnixSeconds,
    });
    if (!verified.ok) {
      throw new KinloomHttpError(
        401,
        'INVALID_CALENDAR_TOKEN',
        'Calendar feed token is invalid or malformed.'
      );
    }

    const user = await this.repository.getUser(verified.claims.email);
    if (!user) {
      throw new KinloomHttpError(
        401,
        'REVOKED_CALENDAR_TOKEN',
        'Calendar feed token is no longer valid because the user account does not exist.'
      );
    }

    const expectedNonce = user.calendar_token_nonce ?? 1;
    if (verified.claims.nonce !== expectedNonce) {
      throw new KinloomHttpError(
        401,
        'REVOKED_CALENDAR_TOKEN',
        'Calendar feed token has been rotated and is no longer valid.'
      );
    }

    const addedAtMs = Date.parse(user.added_at);
    if (Number.isFinite(addedAtMs) && verified.claims.issuedAtUnix < Math.floor(addedAtMs / 1000)) {
      throw new KinloomHttpError(
        401,
        'REVOKED_CALENDAR_TOKEN',
        'Calendar feed token was issued prior to the current user account.'
      );
    }

    return { email: user.email, nonce: expectedNonce };
  }

  private async loadCachedCalendarData(
    headRevisionId: RevisionId,
    referenceYear: number
  ): Promise<CachedCalendarArchiveData> {
    if (
      this.milestoneCache !== null &&
      this.milestoneCache.headRevisionId === headRevisionId &&
      this.milestoneCache.referenceYear === referenceYear
    ) {
      return this.milestoneCache;
    }

    const cacheKey = `${headRevisionId}:${referenceYear}`;
    const existing = this.inFlightMilestoneLoads.get(cacheKey);
    if (existing) {
      return existing;
    }

    const loadPromise = (async (): Promise<CachedCalendarArchiveData> => {
      const loaded =
        typeof this.repository.loadActiveEntitiesByTypes === 'function'
          ? await this.repository.loadActiveEntitiesByTypes(CALENDAR_ENTITY_TYPES)
          : await this.repository.loadActiveSnapshot();
      const collections = extractCollectionsFromEntityRows(loaded.entities, CALENDAR_ENTITY_TYPES);
      // Strictly deceased/historical milestones only (zero living people or living-named events).
      const milestones = extractCalendarMilestones({
        people: collections.people,
        events: collections.events,
        privacy: this.siteConfig.privacy,
        referenceYear,
      });
      const data: CachedCalendarArchiveData = {
        headRevisionId: loaded.head_revision_id,
        referenceYear,
        milestones,
      };
      if (this.milestoneCache === null || data.headRevisionId >= this.milestoneCache.headRevisionId) {
        this.milestoneCache = data;
      }
      return data;
    })();

    if (this.inFlightMilestoneLoads.size < MAX_IN_FLIGHT_CALENDAR_LOADS) {
      this.inFlightMilestoneLoads.set(cacheKey, loadPromise);
      const cleanup = (): void => {
        if (this.inFlightMilestoneLoads.get(cacheKey) === loadPromise) {
          this.inFlightMilestoneLoads.delete(cacheKey);
        }
      };
      loadPromise.then(cleanup, cleanup);
    }
    return loadPromise;
  }

  async getMilestonesIcs(params: {
    readonly origin: string;
    readonly token: string | null;
    readonly authenticatedUserEmail: string | null;
    readonly categoriesParam: string | null;
    readonly ifNoneMatch: string | null;
  }): Promise<CalendarFeedResult> {
    let isAuthenticatedUser = params.authenticatedUserEmail !== null;

    if (params.token !== null && params.token.trim().length > 0) {
      await this.verifyFeedToken({
        token: params.token,
        expectedOrigin: params.origin,
      });
      isAuthenticatedUser = true;
    } else if (this.mode === 'private' && !isAuthenticatedUser) {
      throw new KinloomHttpError(
        401,
        'UNAUTHORIZED',
        'Authentication or a valid calendar feed token is required for private archive calendars.'
      );
    }

    const categories = parseRequestedCalendarCategories(params.categoriesParam);
    const referenceYear = this.clock.currentYear();

    const headRevisionId = await this.repository.getHeadRevisionId();
    const catsKey = [...categories].toSorted().join('.');
    const etag = `W/"cal-v2-r${headRevisionId}-${this.mode}-${catsKey}-${referenceYear}"`;
    const isPrivateCache = this.mode === 'private' || isAuthenticatedUser;

    if (matchesIfNoneMatch(params.ifNoneMatch, etag)) {
      return {
        status: 'not_modified',
        etag,
        headRevisionId,
        isPrivateCache,
      };
    }

    const cached = await this.loadCachedCalendarData(headRevisionId, referenceYear);
    const milestones =
      categories.length === CALENDAR_MILESTONE_CATEGORIES.length
        ? cached.milestones
        : cached.milestones.filter((m) => categories.includes(m.category));

    const calendarName = `${this.siteConfig.site.title} Milestones`;
    const body = serializeMilestonesToIcs(milestones, {
      calendarName,
      siteOrigin: params.origin,
      dtstampDate: this.clock.now(),
    });

    const effectiveEtag =
      cached.headRevisionId === headRevisionId
        ? etag
        : `W/"cal-v2-r${cached.headRevisionId}-${this.mode}-${catsKey}-${referenceYear}"`;

    return {
      status: 'ok',
      etag: effectiveEtag,
      headRevisionId: cached.headRevisionId,
      body,
      isPrivateCache,
    };
  }
}
