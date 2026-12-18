/**
 * Built-in tokenized RSS 2.0 + iTunes podcast feed and audio enclosure service with
 * fail-closed living-person privacy, per-user nonce revocation, and revision-aware ETag caching.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered contract):
 * - Reads raw `person` and `narrative` rows via `EntityReadStore.loadActiveEntitiesByTypes`
 *   (falling back to `loadActiveSnapshot` when omitted) so {@link extractPodcastEpisodes} has
 *   complete living-person name lists for {@link resolveEffectiveLiving} and living-name
 *   title/description scrubbing before redaction.
 * - Strictly excludes all living people and all narratives linked to a living relative in BOTH
 *   `public` and `private` modes.
 * - Caches only token-independent extracted episodes and eligible audio allowlists per
 *   `(headRevisionId, referenceYear)`; RSS XML is serialized per request so user tokens and
 *   origins are never shared across callers.
 * - Audio enclosure streaming is isolated to `/api/podcast/audio/*`, restricted strictly to
 *   audio keys referenced by eligible (non-living) narratives, and delegates byte-range reading
 *   to {@link MediaService.getMedia} for defense-in-depth living-person `404` enforcement.
 */

import {
  type AccessControlStore,
  type Clock,
  type EntityReadStore,
  extractCollectionsFromEntityRows,
  extractPodcastEpisodes,
  type KinloomSiteConfig,
  type NonKinshipEntityType,
  normalizePodcastMediaKey,
  PODCAST_EPISODE_KINDS,
  type PodcastEpisode,
  type PodcastEpisodeKind,
  type PodcastTokenResponse,
  type RevisionId,
  type RevisionLogStore,
  type StoredMediaObject,
  serializePodcastFeedXml,
} from '@kinloom/core';
import { matchesIfNoneMatch, sha256Hex } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import type { MediaService } from './mediaService.js';
import { signPodcastToken, verifyPodcastToken } from './podcastToken.js';

export interface PodcastServiceDeps {
  readonly repository: EntityReadStore & RevisionLogStore & AccessControlStore;
  readonly mediaService: MediaService;
  readonly clock: Clock;
  readonly siteConfig: KinloomSiteConfig;
  readonly sessionSecret: string;
  readonly previousSessionSecret?: string | undefined;
  readonly mode: 'public' | 'private';
}

export type PodcastFeedResult =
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

export interface PodcastAudioResult {
  readonly status: 200 | 206;
  readonly object: StoredMediaObject;
  readonly isPrivateCache: boolean;
}

const VALID_KIND_SET = new Set<string>(PODCAST_EPISODE_KINDS);
const PODCAST_ENTITY_TYPES: readonly NonKinshipEntityType[] = ['person', 'narrative'];
const MAX_IN_FLIGHT_PODCAST_LOADS = 8;

interface CachedPodcastArchiveData {
  readonly headRevisionId: RevisionId;
  readonly referenceYear: number;
  readonly episodes: readonly PodcastEpisode[];
  readonly eligibleAudioKeys: ReadonlySet<string>;
}

export function parseRequestedPodcastKinds(raw: string | null): readonly PodcastEpisodeKind[] {
  if (!raw || raw.trim().length === 0) {
    return PODCAST_EPISODE_KINDS;
  }
  const parsed: PodcastEpisodeKind[] = [];
  for (const part of raw.split(',')) {
    const normalized = part.trim().toLowerCase();
    if (VALID_KIND_SET.has(normalized)) {
      const kind = normalized as PodcastEpisodeKind;
      if (!parsed.includes(kind)) {
        parsed.push(kind);
      }
    }
  }
  return parsed.length > 0 ? parsed : PODCAST_EPISODE_KINDS;
}

function stripTrailingSlashes(value: string): string {
  const trimmed = value.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return trimmed.slice(0, end);
}

function buildPodcastUrls(origin: string, token: string): { feedUrl: string; podcastUrl: string } {
  const cleanOrigin = stripTrailingSlashes(origin);
  const feedUrl = `${cleanOrigin}/api/podcast/feed.xml?token=${encodeURIComponent(token)}`;
  const podcastUrl = feedUrl.replace(/^https?:\/\//i, 'podcast://');
  return { feedUrl, podcastUrl };
}

function buildSelfFeedUrl(params: {
  readonly origin: string;
  readonly token: string | null;
  readonly kinds: readonly PodcastEpisodeKind[];
}): string {
  const cleanOrigin = stripTrailingSlashes(params.origin);
  const url = new URL('/api/podcast/feed.xml', cleanOrigin);
  if (params.token) {
    url.searchParams.set('token', params.token);
  }
  if (params.kinds.length > 0 && params.kinds.length < PODCAST_EPISODE_KINDS.length) {
    url.searchParams.set('kinds', params.kinds.join(','));
  }
  return url.toString();
}

export class PodcastService {
  private readonly repository: EntityReadStore & RevisionLogStore & AccessControlStore;
  private readonly mediaService: MediaService;
  private readonly clock: Clock;
  private readonly siteConfig: KinloomSiteConfig;
  private readonly sessionSecret: string;
  private readonly previousSessionSecret: string | undefined;
  private readonly mode: 'public' | 'private';
  private episodeCache: CachedPodcastArchiveData | null = null;
  private readonly inFlightEpisodeLoads = new Map<string, Promise<CachedPodcastArchiveData>>();

  constructor(deps: PodcastServiceDeps) {
    this.repository = deps.repository;
    this.mediaService = deps.mediaService;
    this.clock = deps.clock;
    this.siteConfig = deps.siteConfig;
    this.sessionSecret = deps.sessionSecret;
    this.previousSessionSecret = deps.previousSessionSecret;
    this.mode = deps.mode;
  }

  async getPodcastToken(params: {
    readonly email: string;
    readonly origin: string;
  }): Promise<PodcastTokenResponse> {
    const normalizedEmail = params.email.trim().toLowerCase();
    const user = await this.repository.getUser(normalizedEmail);
    if (!user) {
      throw new KinloomHttpError(401, 'UNAUTHORIZED', 'Signed-in user account was not found.');
    }

    const nonce = user.podcast_token_nonce ?? 1;
    const nowUnixSeconds = Math.floor(this.clock.now().getTime() / 1000);
    const token = await signPodcastToken(
      {
        canonicalOrigin: params.origin,
        email: user.email,
        nonce,
        issuedAtUnix: nowUnixSeconds,
      },
      this.sessionSecret
    );
    const { feedUrl, podcastUrl } = buildPodcastUrls(params.origin, token);

    return {
      token,
      feed_url: feedUrl,
      podcast_url: podcastUrl,
      archive_mode: this.mode,
    };
  }

  async rotatePodcastToken(params: {
    readonly email: string;
    readonly origin: string;
  }): Promise<PodcastTokenResponse> {
    const normalizedEmail = params.email.trim().toLowerCase();
    let nextNonce: number | null = null;

    if (typeof this.repository.bumpUserPodcastTokenNonce === 'function') {
      nextNonce = await this.repository.bumpUserPodcastTokenNonce(normalizedEmail);
    } else {
      const existing = await this.repository.getUser(normalizedEmail);
      if (existing) {
        nextNonce = (existing.podcast_token_nonce ?? 1) + 1;
        await this.repository.upsertUser({
          ...existing,
          podcast_token_nonce: nextNonce,
        });
      }
    }

    if (nextNonce === null) {
      throw new KinloomHttpError(401, 'UNAUTHORIZED', 'Signed-in user account was not found.');
    }

    const nowUnixSeconds = Math.floor(this.clock.now().getTime() / 1000);
    const token = await signPodcastToken(
      {
        canonicalOrigin: params.origin,
        email: normalizedEmail,
        nonce: nextNonce,
        issuedAtUnix: nowUnixSeconds,
      },
      this.sessionSecret
    );
    const { feedUrl, podcastUrl } = buildPodcastUrls(params.origin, token);

    return {
      token,
      feed_url: feedUrl,
      podcast_url: podcastUrl,
      archive_mode: this.mode,
    };
  }

  async verifyFeedToken(params: {
    readonly token: string;
    readonly expectedOrigin: string;
  }): Promise<{ readonly email: string; readonly nonce: number }> {
    const nowUnixSeconds = Math.floor(this.clock.now().getTime() / 1000);
    const verified = await verifyPodcastToken({
      token: params.token,
      expectedOrigin: params.expectedOrigin,
      primarySecret: this.sessionSecret,
      previousSecret: this.previousSessionSecret,
      nowUnixSeconds,
    });
    if (!verified.ok) {
      throw new KinloomHttpError(401, 'INVALID_PODCAST_TOKEN', 'Podcast feed token is invalid or malformed.');
    }

    const user = await this.repository.getUser(verified.claims.email);
    if (!user) {
      throw new KinloomHttpError(
        401,
        'REVOKED_PODCAST_TOKEN',
        'Podcast feed token is no longer valid because the user account does not exist.'
      );
    }

    const expectedNonce = user.podcast_token_nonce ?? 1;
    if (verified.claims.nonce !== expectedNonce) {
      throw new KinloomHttpError(
        401,
        'REVOKED_PODCAST_TOKEN',
        'Podcast feed token has been rotated and is no longer valid.'
      );
    }

    const addedAtMs = Date.parse(user.added_at);
    if (Number.isFinite(addedAtMs) && verified.claims.issuedAtUnix < Math.floor(addedAtMs / 1000)) {
      throw new KinloomHttpError(
        401,
        'REVOKED_PODCAST_TOKEN',
        'Podcast feed token was issued prior to the current user account.'
      );
    }

    return { email: user.email, nonce: expectedNonce };
  }

  private resolveReferenceYear(): number {
    return this.siteConfig.privacy.referenceYear ?? this.clock.currentYear();
  }

  private async loadCachedPodcastData(
    headRevisionId: RevisionId,
    referenceYear: number
  ): Promise<CachedPodcastArchiveData> {
    if (
      this.episodeCache !== null &&
      this.episodeCache.headRevisionId === headRevisionId &&
      this.episodeCache.referenceYear === referenceYear
    ) {
      return this.episodeCache;
    }

    const cacheKey = `${headRevisionId}:${referenceYear}`;
    const existing = this.inFlightEpisodeLoads.get(cacheKey);
    if (existing) {
      return existing;
    }

    const loadPromise = (async (): Promise<CachedPodcastArchiveData> => {
      const loaded =
        typeof this.repository.loadActiveEntitiesByTypes === 'function'
          ? await this.repository.loadActiveEntitiesByTypes(PODCAST_ENTITY_TYPES)
          : await this.repository.loadActiveSnapshot();
      const collections = extractCollectionsFromEntityRows(loaded.entities, PODCAST_ENTITY_TYPES);
      // Strictly deceased/historical narrated episodes only (zero living people or living-linked narratives).
      const episodes = extractPodcastEpisodes({
        people: collections.people,
        narratives: collections.narratives,
        privacy: this.siteConfig.privacy,
        referenceYear,
      });
      const data: CachedPodcastArchiveData = {
        headRevisionId: loaded.head_revision_id,
        referenceYear,
        episodes,
        eligibleAudioKeys: new Set(episodes.map((ep) => ep.mediaKey)),
      };
      if (this.episodeCache === null || data.headRevisionId >= this.episodeCache.headRevisionId) {
        this.episodeCache = data;
      }
      return data;
    })();

    if (this.inFlightEpisodeLoads.size < MAX_IN_FLIGHT_PODCAST_LOADS) {
      this.inFlightEpisodeLoads.set(cacheKey, loadPromise);
      const cleanup = (): void => {
        if (this.inFlightEpisodeLoads.get(cacheKey) === loadPromise) {
          this.inFlightEpisodeLoads.delete(cacheKey);
        }
      };
      loadPromise.then(cleanup, cleanup);
    }
    return loadPromise;
  }

  private async getEligibleAudioAllowlist(referenceYear: number): Promise<ReadonlySet<string>> {
    const headRevisionId = await this.repository.getHeadRevisionId();
    const cached = await this.loadCachedPodcastData(headRevisionId, referenceYear);
    return cached.eligibleAudioKeys;
  }

  async getFeedXml(params: {
    readonly origin: string;
    readonly token: string | null;
    readonly authenticatedUserEmail: string | null;
    readonly kindsParam: string | null;
    readonly ifNoneMatch: string | null;
  }): Promise<PodcastFeedResult> {
    let isAuthenticatedUser = params.authenticatedUserEmail !== null;
    let verifiedToken: string | null = null;

    if (params.token !== null && params.token.trim().length > 0) {
      await this.verifyFeedToken({
        token: params.token,
        expectedOrigin: params.origin,
      });
      verifiedToken = params.token.trim();
      isAuthenticatedUser = true;
    } else if (this.mode === 'private' && !isAuthenticatedUser) {
      throw new KinloomHttpError(
        401,
        'UNAUTHORIZED',
        'Authentication or a valid podcast feed token is required for private archive podcasts.'
      );
    }

    const kinds = parseRequestedPodcastKinds(params.kindsParam);
    const referenceYear = this.resolveReferenceYear();

    const headRevisionId = await this.repository.getHeadRevisionId();
    const kindsKey = [...kinds].toSorted().join('.');
    const tokenTag = verifiedToken ? (await sha256Hex(verifiedToken)).slice(0, 16) : 'anon';
    const etag = `W/"pod-r${headRevisionId}-${this.mode}-${kindsKey}-${referenceYear}-${tokenTag}"`;
    const isPrivateCache = this.mode === 'private' || isAuthenticatedUser;

    if (matchesIfNoneMatch(params.ifNoneMatch, etag)) {
      return {
        status: 'not_modified',
        etag,
        headRevisionId,
        isPrivateCache,
      };
    }

    const cached = await this.loadCachedPodcastData(headRevisionId, referenceYear);
    const episodes =
      kinds.length === PODCAST_EPISODE_KINDS.length
        ? cached.episodes
        : cached.episodes.filter((ep) => kinds.includes(ep.kind));

    const podcastTitle = `${this.siteConfig.site.title} Podcast`;
    const podcastDescription =
      this.siteConfig.site.description?.trim() ||
      `Narrated family biographies and stories from ${this.siteConfig.site.title}.`;
    const selfFeedUrl = buildSelfFeedUrl({
      origin: params.origin,
      token: verifiedToken,
      kinds,
    });

    const body = serializePodcastFeedXml(episodes, {
      title: podcastTitle,
      description: podcastDescription,
      siteOrigin: params.origin,
      selfFeedUrl,
      author: this.siteConfig.site.title,
      buildDate: this.clock.now(),
      token: verifiedToken,
    });

    const effectiveEtag =
      cached.headRevisionId === headRevisionId
        ? etag
        : `W/"pod-r${cached.headRevisionId}-${this.mode}-${kindsKey}-${referenceYear}-${tokenTag}"`;

    return {
      status: 'ok',
      etag: effectiveEtag,
      headRevisionId: cached.headRevisionId,
      body,
      isPrivateCache,
    };
  }

  async getAudioEnclosure(params: {
    readonly key: string;
    readonly origin: string;
    readonly token: string | null;
    readonly authenticatedUserEmail: string | null;
    readonly rangeHeader: string | null;
  }): Promise<PodcastAudioResult> {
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
        'Authentication or a valid podcast feed token is required for private archive audio.'
      );
    }

    const normalizedKey = normalizePodcastMediaKey(params.key);
    if (!normalizedKey) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Podcast audio enclosure was not found.');
    }

    // Restrict /api/podcast/audio/* strictly to audio files referenced by eligible (non-living) narratives.
    // Cached by (headRevisionId, referenceYear) so 206 byte-range chunk requests never reload the full snapshot.
    const referenceYear = this.resolveReferenceYear();
    const eligibleAudioKeys = await this.getEligibleAudioAllowlist(referenceYear);
    if (!eligibleAudioKeys.has(normalizedKey)) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Podcast audio enclosure was not found.');
    }

    // Defense-in-depth: also delegate to MediaService.getMedia for living-person 404 checks and HTTP Range 206.
    const mediaResult = await this.mediaService.getMedia({
      prefix: 'media',
      key: normalizedKey,
      rangeHeader: params.rangeHeader,
    });

    return {
      status: mediaResult.status,
      object: mediaResult.object,
      isPrivateCache: this.mode === 'private' || isAuthenticatedUser,
    };
  }
}
