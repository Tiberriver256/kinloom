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
  extractCollectionsFromEntityRows,
  type KinloomSiteConfig,
  type NonKinshipEntityType,
  type RevisionLogStore,
} from '@kinloom/core';
import { extractCalendarMilestonesFast, serializeMilestonesToIcsFast } from './calendarFastPath.js';
import { signCalendarToken, verifyCalendarToken } from './calendarToken.js';
import {
  assertFeedReadAccess,
  buildPrivacyCacheKey,
  type ConditionalFeedResult,
  checkFeedNotModified,
  createFeedRevisionCache,
  createFeedTokenErrors,
  createFeedTokenLifecycle,
  type FeedRevisionCache,
  type FeedTokenLifecycle,
  parseCommaSeparatedEnumFilter,
  resolveFeedReferenceYear,
  stripTrailingSlashes,
} from './feedHelpers.js';

export interface CalendarServiceDeps {
  readonly repository: EntityReadStore & RevisionLogStore & AccessControlStore;
  readonly clock: Clock;
  readonly siteConfig: KinloomSiteConfig;
  readonly sessionSecret: string;
  readonly previousSessionSecret?: string | undefined;
  readonly mode: 'public' | 'private';
}

export type CalendarFeedResult = ConditionalFeedResult;

const VALID_CATEGORY_SET = new Set<string>(CALENDAR_MILESTONE_CATEGORIES);
const CALENDAR_ENTITY_TYPES: readonly NonKinshipEntityType[] = ['person', 'event'];

export function parseRequestedCalendarCategories(raw: string | null): readonly CalendarMilestoneCategory[] {
  return parseCommaSeparatedEnumFilter(raw, CALENDAR_MILESTONE_CATEGORIES, VALID_CATEGORY_SET);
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
  private readonly mode: 'public' | 'private';
  private readonly tokenLifecycle: FeedTokenLifecycle;
  private readonly milestoneCache: FeedRevisionCache<readonly CalendarMilestone[]>;

  constructor(deps: CalendarServiceDeps) {
    this.repository = deps.repository;
    this.clock = deps.clock;
    this.siteConfig = deps.siteConfig;
    this.mode = deps.mode;
    this.tokenLifecycle = createFeedTokenLifecycle({
      repository: deps.repository,
      clock: deps.clock,
      sessionSecret: deps.sessionSecret,
      previousSessionSecret: deps.previousSessionSecret,
      signToken: signCalendarToken,
      verifyToken: verifyCalendarToken,
      getUserNonce: (user) => user.calendar_token_nonce,
      withUserNonce: (user, nonce) => ({ ...user, calendar_token_nonce: nonce }),
      tryBumpUserNonce: (repository, email) =>
        typeof repository.bumpUserCalendarTokenNonce === 'function'
          ? repository.bumpUserCalendarTokenNonce(email)
          : undefined,
      errors: createFeedTokenErrors('Calendar', {
        invalid: 'INVALID_CALENDAR_TOKEN',
        revoked: 'REVOKED_CALENDAR_TOKEN',
      }),
    });
    this.milestoneCache = createFeedRevisionCache({
      repository: deps.repository,
      entityTypes: CALENDAR_ENTITY_TYPES,
      cacheNamespace: `calendar:${buildPrivacyCacheKey(this.siteConfig.privacy)}`,
      buildData: ({ entities, referenceYear }) => {
        const collections = extractCollectionsFromEntityRows(entities, CALENDAR_ENTITY_TYPES);
        // Strictly deceased/historical milestones only (zero living people or living-named events).
        return extractCalendarMilestonesFast({
          people: collections.people,
          events: collections.events,
          privacy: this.siteConfig.privacy,
          referenceYear,
        });
      },
    });
  }

  async getCalendarToken(params: {
    readonly email: string;
    readonly origin: string;
  }): Promise<CalendarTokenResponse> {
    const token = await this.tokenLifecycle.issueToken(params);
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
    const token = await this.tokenLifecycle.rotateToken(params);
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
    return this.tokenLifecycle.verifyToken(params);
  }

  async getMilestonesIcs(params: {
    readonly origin: string;
    readonly token: string | null;
    readonly authenticatedUserEmail: string | null;
    readonly categoriesParam: string | null;
    readonly ifNoneMatch: string | null;
  }): Promise<CalendarFeedResult> {
    const { isPrivateCache } = await assertFeedReadAccess({
      mode: this.mode,
      origin: params.origin,
      token: params.token,
      authenticatedUserEmail: params.authenticatedUserEmail,
      feedLabel: 'calendar',
      resourceLabel: 'calendars',
      verifyToken: (input) => this.verifyFeedToken(input),
    });

    const categories = parseRequestedCalendarCategories(params.categoriesParam);
    const referenceYear = resolveFeedReferenceYear(this.siteConfig, this.clock);

    const headRevisionId = await this.repository.getHeadRevisionId();
    const catsKey = [...categories].toSorted().join('.');
    const etag = `W/"cal-v2-r${headRevisionId}-${this.mode}-${catsKey}-${referenceYear}"`;

    const notModified = checkFeedNotModified({
      ifNoneMatch: params.ifNoneMatch,
      etag,
      headRevisionId,
      isPrivateCache,
    });
    if (notModified) {
      return notModified;
    }

    const cached = await this.milestoneCache.load(headRevisionId, referenceYear);
    const milestones =
      categories.length === CALENDAR_MILESTONE_CATEGORIES.length
        ? cached.data
        : cached.data.filter((m) => categories.includes(m.category));

    const calendarName = `${this.siteConfig.site.title} Milestones`;
    const calendarDescription =
      this.siteConfig.site.description?.trim() ||
      `Recurring historical birthdays, anniversaries, and memorials from ${this.siteConfig.site.title}.`;
    const body = serializeMilestonesToIcsFast(milestones, {
      calendarName,
      calendarDescription,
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
