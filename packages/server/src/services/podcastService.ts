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
  type AssetHandler,
  buildPodcastArtworkUrl,
  type Clock,
  type DocumentaryStory,
  DocumentaryStorySchema,
  type EntityReadStore,
  extractCollectionsFromEntityRows,
  extractPodcastEpisodes,
  KINLOOM_PODCAST_ARTWORK_SIZE,
  type KinloomSiteConfig,
  type NonKinshipEntityType,
  normalizePodcastMediaKey,
  PODCAST_EPISODE_KINDS,
  type PodcastEpisode,
  type PodcastEpisodeKind,
  type PodcastTokenResponse,
  type RevisionId,
  type RevisionLogStore,
  renderPodcastArtworkSvg,
  resolveBrandSpec,
  type StoredMediaObject,
  StoryManifestSchema,
  serializePodcastFeedXml,
} from '@kinloom/core';
import { matchesIfNoneMatch, sha256Hex } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import type { OgImageCache, OgImageRasterizer } from '../http/pluginLifecycle.js';
import {
  computeOgBrandConfigHash,
  DEFAULT_OG_RASTERIZE_TIMEOUT_MS,
} from '../http/routes/privacyAndOgRoutes.js';
import {
  createFeedRevisionCache,
  createFeedTokenErrors,
  createFeedTokenLifecycle,
  type FeedRevisionCache,
  type FeedTokenLifecycle,
  parseCommaSeparatedEnumFilter,
  resolveFeedReferenceYear,
  stripTrailingSlashes,
} from './feedHelpers.js';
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
  readonly assetHandler?: AssetHandler | undefined;
  readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  readonly ogImageCache?: OgImageCache | undefined;
}

export type PodcastArtworkResult =
  | {
      readonly status: 'png';
      readonly bytes: Uint8Array;
      readonly isPrivateCache: boolean;
    }
  | {
      readonly status: 'stream';
      readonly response: Response;
      readonly isPrivateCache: boolean;
    }
  | {
      readonly status: 'redirect';
      readonly location: string;
      readonly isPrivateCache: boolean;
    };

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
const SAFE_STORY_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;

function isValidPngBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

async function rasterizePodcastArtworkWithTimeout(
  rasterizer: OgImageRasterizer,
  svg: string,
  timeoutMs: number
): Promise<Uint8Array> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Podcast artwork rasterization timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      rasterizer.rasterizeSvgToPng(svg, {
        width: KINLOOM_PODCAST_ARTWORK_SIZE,
        height: KINLOOM_PODCAST_ARTWORK_SIZE,
      }),
      timeoutPromise,
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

interface CachedPodcastArchiveData {
  readonly episodes: readonly PodcastEpisode[];
  readonly eligibleAudioKeys: ReadonlySet<string>;
}

export function parseRequestedPodcastKinds(raw: string | null): readonly PodcastEpisodeKind[] {
  return parseCommaSeparatedEnumFilter(raw, PODCAST_EPISODE_KINDS, VALID_KIND_SET);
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
  private readonly mode: 'public' | 'private';
  private readonly assetHandler: AssetHandler | undefined;
  private readonly ogImageRasterizer: OgImageRasterizer | undefined;
  private readonly ogImageCache: OgImageCache | undefined;
  private readonly tokenLifecycle: FeedTokenLifecycle;
  private readonly episodeCache: FeedRevisionCache<CachedPodcastArchiveData, string>;
  private artworkPngCache: Uint8Array | null = null;

  constructor(deps: PodcastServiceDeps) {
    this.repository = deps.repository;
    this.mediaService = deps.mediaService;
    this.clock = deps.clock;
    this.siteConfig = deps.siteConfig;
    this.mode = deps.mode;
    this.assetHandler = deps.assetHandler;
    this.ogImageRasterizer = deps.ogImageRasterizer;
    this.ogImageCache = deps.ogImageCache;
    this.tokenLifecycle = createFeedTokenLifecycle({
      repository: deps.repository,
      clock: deps.clock,
      sessionSecret: deps.sessionSecret,
      previousSessionSecret: deps.previousSessionSecret,
      signToken: signPodcastToken,
      verifyToken: verifyPodcastToken,
      getUserNonce: (user) => user.podcast_token_nonce,
      withUserNonce: (user, nonce) => ({ ...user, podcast_token_nonce: nonce }),
      tryBumpUserNonce: (repository, email) =>
        typeof repository.bumpUserPodcastTokenNonce === 'function'
          ? repository.bumpUserPodcastTokenNonce(email)
          : undefined,
      errors: createFeedTokenErrors('Podcast', {
        invalid: 'INVALID_PODCAST_TOKEN',
        revoked: 'REVOKED_PODCAST_TOKEN',
      }),
    });
    this.episodeCache = createFeedRevisionCache({
      repository: deps.repository,
      entityTypes: PODCAST_ENTITY_TYPES,
      loadExtra: (origin: string) => this.loadDocumentaryStories(origin),
      buildData: ({ entities, referenceYear, extra: stories }) => {
        const collections = extractCollectionsFromEntityRows(entities, PODCAST_ENTITY_TYPES);
        // Strictly deceased/historical narrated episodes only (zero living people or living-linked narratives/stories).
        const episodes = extractPodcastEpisodes({
          people: collections.people,
          narratives: collections.narratives,
          stories,
          privacy: this.siteConfig.privacy,
          referenceYear,
        });
        return {
          episodes,
          eligibleAudioKeys: new Set(episodes.map((ep) => ep.mediaKey)),
        };
      },
    });
  }

  async getPodcastToken(params: {
    readonly email: string;
    readonly origin: string;
  }): Promise<PodcastTokenResponse> {
    const token = await this.tokenLifecycle.issueToken(params);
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
    const token = await this.tokenLifecycle.rotateToken(params);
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
    return this.tokenLifecycle.verifyToken(params);
  }

  private async loadDocumentaryStories(origin: string): Promise<readonly DocumentaryStory[]> {
    const assetHandler = this.assetHandler;
    if (!assetHandler) {
      return [];
    }
    try {
      const manifestUrl = new URL('/stories/stories-manifest.json', origin);
      const manifestRes = await assetHandler.fetch(new Request(manifestUrl.toString(), { method: 'GET' }));
      if (!manifestRes.ok) {
        await manifestRes.body?.cancel().catch(() => undefined);
        return [];
      }
      const rawManifest: unknown = await manifestRes.json();
      const parsedManifest = StoryManifestSchema.safeParse(rawManifest);
      if (!parsedManifest.success) {
        return [];
      }
      const documentaryEntries = parsedManifest.data.stories.filter(
        (entry) => entry.format === 'documentary' && SAFE_STORY_SLUG_PATTERN.test(entry.slug.trim())
      );
      if (documentaryEntries.length === 0) {
        return [];
      }
      const loaded = await Promise.all(
        documentaryEntries.map(async (entry): Promise<DocumentaryStory | null> => {
          try {
            const storyUrl = new URL(`/stories/${encodeURIComponent(entry.slug.trim())}.story.json`, origin);
            const res = await assetHandler.fetch(new Request(storyUrl.toString(), { method: 'GET' }));
            if (!res.ok) {
              await res.body?.cancel().catch(() => undefined);
              return null;
            }
            const rawStory: unknown = await res.json();
            const parsedStory = DocumentaryStorySchema.safeParse(rawStory);
            return parsedStory.success ? parsedStory.data : null;
          } catch {
            return null;
          }
        })
      );
      return loaded.filter((story): story is DocumentaryStory => story !== null);
    } catch {
      return [];
    }
  }

  private async getEligibleAudioAllowlist(
    referenceYear: number,
    origin: string
  ): Promise<ReadonlySet<string>> {
    const headRevisionId = await this.repository.getHeadRevisionId();
    const cached = await this.episodeCache.load(headRevisionId, referenceYear, origin);
    return cached.data.eligibleAudioKeys;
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
    const referenceYear = resolveFeedReferenceYear(this.siteConfig, this.clock);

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

    const cached = await this.episodeCache.load(headRevisionId, referenceYear, params.origin);
    const episodes =
      kinds.length === PODCAST_EPISODE_KINDS.length
        ? cached.data.episodes
        : cached.data.episodes.filter((ep) => kinds.includes(ep.kind));

    const podcastTitle = `${this.siteConfig.site.title} Podcast`;
    const podcastDescription =
      this.siteConfig.site.description?.trim() ||
      `Narrated family biographies and stories from ${this.siteConfig.site.title}.`;
    const selfFeedUrl = buildSelfFeedUrl({
      origin: params.origin,
      token: verifiedToken,
      kinds,
    });
    const artworkUrl = buildPodcastArtworkUrl({
      siteOrigin: params.origin,
      token: verifiedToken,
    });

    const body = serializePodcastFeedXml(episodes, {
      title: podcastTitle,
      description: podcastDescription,
      siteOrigin: params.origin,
      selfFeedUrl,
      artworkUrl,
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

  async getArtworkPng(params: {
    readonly origin: string;
    readonly token: string | null;
    readonly authenticatedUserEmail: string | null;
    readonly headOnly: boolean;
  }): Promise<PodcastArtworkResult> {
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
        'Authentication or a valid podcast feed token is required for private archive podcast artwork.'
      );
    }

    const isPrivateCache = this.mode === 'private' || isAuthenticatedUser;

    if (this.ogImageRasterizer) {
      if (this.artworkPngCache) {
        return {
          status: 'png',
          bytes: this.artworkPngCache,
          isPrivateCache,
        };
      }
      const cacheKey = `podcast-artwork-v1-${computeOgBrandConfigHash(this.siteConfig)}`;
      if (this.ogImageCache) {
        try {
          const cached = await this.ogImageCache.get(cacheKey);
          if (cached && isValidPngBytes(cached)) {
            this.artworkPngCache = cached;
            return {
              status: 'png',
              bytes: cached,
              isPrivateCache,
            };
          }
        } catch {
          // Cache read failure falls through to rasterization.
        }
      }
      try {
        const spec = resolveBrandSpec(this.siteConfig);
        const svg = renderPodcastArtworkSvg({
          title: spec.title,
          subtitle: spec.subtitle,
          surface: spec.surface,
          accent: spec.accent,
        });
        const bytes = await rasterizePodcastArtworkWithTimeout(
          this.ogImageRasterizer,
          svg,
          DEFAULT_OG_RASTERIZE_TIMEOUT_MS
        );
        if (isValidPngBytes(bytes)) {
          this.artworkPngCache = bytes;
          if (this.ogImageCache) {
            void this.ogImageCache.put(cacheKey, bytes).catch(() => undefined);
          }
          return {
            status: 'png',
            bytes,
            isPrivateCache,
          };
        }
      } catch {
        // Rasterization failure falls back to /icon-512.png below.
      }
    }

    if (this.assetHandler) {
      try {
        const iconUrl = new URL('/icon-512.png', params.origin);
        const iconRes = await this.assetHandler.fetch(
          new Request(iconUrl.toString(), { method: params.headOnly ? 'HEAD' : 'GET' })
        );
        const contentType = iconRes.headers.get('content-type')?.toLowerCase() ?? '';
        if (iconRes.ok && contentType.includes('image/png')) {
          return {
            status: 'stream',
            response: iconRes,
            isPrivateCache,
          };
        }
        await iconRes.body?.cancel().catch(() => undefined);
      } catch {
        // Fall through to redirect fallback below.
      }
    }

    return {
      status: 'redirect',
      location: '/icon-512.png',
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

    // Restrict /api/podcast/audio/* strictly to audio files referenced by eligible (non-living) narratives/stories.
    // Cached by (headRevisionId, referenceYear) so 206 byte-range chunk requests never reload the full snapshot.
    const referenceYear = resolveFeedReferenceYear(this.siteConfig, this.clock);
    const eligibleAudioKeys = await this.getEligibleAudioAllowlist(referenceYear, params.origin);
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
