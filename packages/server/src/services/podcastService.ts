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
  extractPodcastChaptersAndTranscripts,
  extractPodcastEpisodes,
  KINLOOM_PODCAST_ARTWORK_SIZE,
  type KinloomSiteConfig,
  type NonKinshipEntityType,
  normalizeMediaReferencePath,
  normalizePodcastMediaKey,
  PODCAST_EPISODE_KINDS,
  type PodcastChapterRecord,
  type PodcastEpisode,
  type PodcastEpisodeKind,
  type PodcastTokenResponse,
  type PodcastTranscriptRecord,
  type RevisionId,
  type RevisionLogStore,
  renderPodcastArtworkSvg,
  resolveBrandSpec,
  type StoredMediaObject,
  StoryManifestSchema,
  serializePodcastChaptersJson,
  serializePodcastFeedXml,
} from '@kinloom/core';
import { matchesIfNoneMatch, sha256Hex } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import type { OgImageCache, OgImageRasterizer } from '../http/pluginLifecycle.js';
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
import { findMediaBlobsLinkedToLiving, type MediaService } from './mediaService.js';
import { computeOgBrandConfigHash, DEFAULT_OG_RASTERIZE_TIMEOUT_MS } from './ogImageHelpers.js';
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

export interface PodcastChaptersResult {
  readonly body: string;
  readonly isPrivateCache: boolean;
}

export interface PodcastTranscriptResult {
  readonly contentType: 'text/vtt; charset=utf-8' | 'text/plain; charset=utf-8';
  readonly body: string;
  readonly isPrivateCache: boolean;
}

const VALID_KIND_SET = new Set<string>(PODCAST_EPISODE_KINDS);
const PODCAST_ENTITY_TYPES: readonly NonKinshipEntityType[] = ['person', 'narrative'];
const SAFE_STORY_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const MAX_AUDIO_HEAD_CONCURRENCY = 8;
const ALLOWED_PODCAST_ARTWORK_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const CONTENT_ADDRESSED_AUDIO_KEY_PATTERN = /^[0-9a-f]{64}\.[a-z0-9]+$/;
const MAX_CONTENT_ADDRESSED_AUDIO_SIZE_CACHE_ENTRIES = 2048;

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  let nextIndex = 0;
  const workerCount = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const idx = nextIndex++;
        const item = items[idx];
        if (item !== undefined) {
          await worker(item);
        }
      }
    })
  );
}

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
  readonly eligibleArtworkKeys: ReadonlySet<string>;
  readonly chaptersByEpisodeId: ReadonlyMap<string, readonly PodcastChapterRecord[]>;
  readonly transcriptsByEpisodeId: ReadonlyMap<string, PodcastTranscriptRecord>;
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
  private readonly contentAddressedAudioSizeCache = new Map<string, number>();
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
      buildData: async ({ entities, referenceYear, extra: stories }) => {
        const collections = extractCollectionsFromEntityRows(entities, PODCAST_ENTITY_TYPES);
        const extractInput = {
          people: collections.people,
          narratives: collections.narratives,
          stories,
          privacy: this.siteConfig.privacy,
          referenceYear,
        };
        // Strictly deceased/historical narrated episodes only (zero living people or living-linked narratives/stories).
        const rawEpisodes = extractPodcastEpisodes(extractInput);
        const extractedExtras = extractPodcastChaptersAndTranscripts(extractInput);

        const keysToHydrate = [
          ...new Set(rawEpisodes.filter((ep) => ep.sizeBytes <= 0).map((ep) => ep.mediaKey)),
        ];

        // Defense-in-depth living-person privacy fence: never emit or serve audio or artwork linked to a
        // living person (e.g. a group photo referenced by a documentary beat) in RSS, chapters JSON,
        // /api/podcast/audio/*, or /api/podcast/image/*.
        const candidateArtworkKeys = new Set<string>();
        for (const ep of rawEpisodes) {
          if (ep.artworkMediaKey) {
            candidateArtworkKeys.add(ep.artworkMediaKey);
          }
        }
        for (const chapters of extractedExtras.chaptersByEpisodeId.values()) {
          for (const chapter of chapters) {
            if (chapter.imgMediaKey) {
              candidateArtworkKeys.add(chapter.imgMediaKey);
            }
          }
        }

        const candidatePrivacyUrls: string[] = [];
        for (const mediaKey of keysToHydrate) {
          candidatePrivacyUrls.push(`/media/${mediaKey}`);
        }
        for (const artKey of candidateArtworkKeys) {
          candidatePrivacyUrls.push(`/media/${artKey}`);
        }
        const livingLinkedUrls = await findMediaBlobsLinkedToLiving(this.repository, candidatePrivacyUrls);
        const isKeyLivingLinked = (mediaKey: string): boolean => {
          const canonical = normalizeMediaReferencePath(`/media/${mediaKey}`) ?? `/media/${mediaKey}`;
          return livingLinkedUrls.has(canonical);
        };

        const hydratedSizes = new Map<string, number>();
        const keysToProbe: string[] = [];
        for (const mediaKey of keysToHydrate) {
          if (isKeyLivingLinked(mediaKey)) {
            continue;
          }
          if (CONTENT_ADDRESSED_AUDIO_KEY_PATTERN.test(mediaKey)) {
            const cachedSize = this.contentAddressedAudioSizeCache.get(mediaKey);
            if (cachedSize !== undefined && cachedSize > 0) {
              hydratedSizes.set(mediaKey, cachedSize);
              continue;
            }
          }
          keysToProbe.push(mediaKey);
        }

        await runWithConcurrency(keysToProbe, MAX_AUDIO_HEAD_CONCURRENCY, async (mediaKey) => {
          try {
            const head = await this.mediaService.headMedia({
              prefix: 'media',
              key: mediaKey,
              skipLivingPrivacyCheck: true,
            });
            if (head.status === 200 && head.sizeBytes > 0) {
              hydratedSizes.set(mediaKey, head.sizeBytes);
              if (CONTENT_ADDRESSED_AUDIO_KEY_PATTERN.test(mediaKey)) {
                if (
                  this.contentAddressedAudioSizeCache.size >= MAX_CONTENT_ADDRESSED_AUDIO_SIZE_CACHE_ENTRIES
                ) {
                  this.contentAddressedAudioSizeCache.clear();
                }
                this.contentAddressedAudioSizeCache.set(mediaKey, head.sizeBytes);
              }
            }
          } catch (err) {
            if (err instanceof KinloomHttpError && err.status === 404) {
              return;
            }
            throw err;
          }
        });

        const episodes: PodcastEpisode[] = [];
        for (const ep of rawEpisodes) {
          if (ep.sizeBytes > 0) {
            episodes.push(ep);
            continue;
          }
          const resolvedSize = hydratedSizes.get(ep.mediaKey);
          if (resolvedSize !== undefined && resolvedSize > 0) {
            episodes.push({ ...ep, sizeBytes: resolvedSize });
          }
        }

        const survivingIds = new Set(episodes.map((ep) => ep.narrativeId));
        const eligibleAudioKeys = new Set(episodes.map((ep) => ep.mediaKey));

        const livingLinkedArtworkKeys = new Set<string>();
        for (const artKey of candidateArtworkKeys) {
          if (isKeyLivingLinked(artKey)) {
            livingLinkedArtworkKeys.add(artKey);
          }
        }

        const safeEpisodes: PodcastEpisode[] = episodes.map((ep) =>
          ep.artworkMediaKey && livingLinkedArtworkKeys.has(ep.artworkMediaKey)
            ? { ...ep, artworkMediaKey: null }
            : ep
        );

        const eligibleArtworkKeys = new Set<string>();
        const chaptersByEpisodeId = new Map<string, readonly PodcastChapterRecord[]>();
        const transcriptsByEpisodeId = new Map<string, PodcastTranscriptRecord>();

        for (const ep of safeEpisodes) {
          if (ep.artworkMediaKey) {
            eligibleArtworkKeys.add(ep.artworkMediaKey);
          }
        }
        for (const [episodeId, chapters] of extractedExtras.chaptersByEpisodeId) {
          if (!survivingIds.has(episodeId)) {
            continue;
          }
          const safeChapters = chapters.map((chapter): PodcastChapterRecord => {
            if (chapter.imgMediaKey && livingLinkedArtworkKeys.has(chapter.imgMediaKey)) {
              return { startTime: chapter.startTime, title: chapter.title };
            }
            return chapter;
          });
          chaptersByEpisodeId.set(episodeId, safeChapters);
          for (const chapter of safeChapters) {
            if (chapter.imgMediaKey) {
              eligibleArtworkKeys.add(chapter.imgMediaKey);
            }
          }
        }
        for (const [episodeId, transcript] of extractedExtras.transcriptsByEpisodeId) {
          if (survivingIds.has(episodeId)) {
            transcriptsByEpisodeId.set(episodeId, transcript);
          }
        }

        return {
          episodes: safeEpisodes,
          eligibleAudioKeys,
          eligibleArtworkKeys,
          chaptersByEpisodeId,
          transcriptsByEpisodeId,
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

  private async loadCachedArchiveData(
    referenceYear: number,
    origin: string
  ): Promise<CachedPodcastArchiveData> {
    const headRevisionId = await this.repository.getHeadRevisionId();
    const cached = await this.episodeCache.load(headRevisionId, referenceYear, origin);
    return cached.data;
  }

  private async assertReadAccess(params: {
    readonly origin: string;
    readonly token: string | null;
    readonly authenticatedUserEmail: string | null;
    readonly resourceLabel: string;
  }): Promise<{ readonly verifiedToken: string | null; readonly isPrivateCache: boolean }> {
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
        `Authentication or a valid podcast feed token is required for private archive ${params.resourceLabel}.`
      );
    }

    return {
      verifiedToken,
      isPrivateCache: this.mode === 'private' || isAuthenticatedUser,
    };
  }

  async getFeedXml(params: {
    readonly origin: string;
    readonly token: string | null;
    readonly authenticatedUserEmail: string | null;
    readonly kindsParam: string | null;
    readonly ifNoneMatch: string | null;
  }): Promise<PodcastFeedResult> {
    const { verifiedToken, isPrivateCache } = await this.assertReadAccess({
      origin: params.origin,
      token: params.token,
      authenticatedUserEmail: params.authenticatedUserEmail,
      resourceLabel: 'podcasts',
    });

    const kinds = parseRequestedPodcastKinds(params.kindsParam);
    const referenceYear = resolveFeedReferenceYear(this.siteConfig, this.clock);

    const headRevisionId = await this.repository.getHeadRevisionId();
    const kindsKey = [...kinds].toSorted().join('.');
    const tokenTag = verifiedToken ? (await sha256Hex(verifiedToken)).slice(0, 16) : 'anon';
    const etag = `W/"pod2-r${headRevisionId}-${this.mode}-${kindsKey}-${referenceYear}-${tokenTag}"`;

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
        : `W/"pod2-r${cached.headRevisionId}-${this.mode}-${kindsKey}-${referenceYear}-${tokenTag}"`;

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
    const { isPrivateCache } = await this.assertReadAccess({
      origin: params.origin,
      token: params.token,
      authenticatedUserEmail: params.authenticatedUserEmail,
      resourceLabel: 'podcast artwork',
    });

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
    const { isPrivateCache } = await this.assertReadAccess({
      origin: params.origin,
      token: params.token,
      authenticatedUserEmail: params.authenticatedUserEmail,
      resourceLabel: 'audio',
    });

    const normalizedKey = normalizePodcastMediaKey(params.key);
    if (!normalizedKey) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Podcast audio enclosure was not found.');
    }

    // Restrict /api/podcast/audio/* strictly to audio files referenced by eligible (non-living) narratives/stories.
    // Cached by (headRevisionId, referenceYear) so 206 byte-range chunk requests never reload the full snapshot.
    const referenceYear = resolveFeedReferenceYear(this.siteConfig, this.clock);
    const cachedData = await this.loadCachedArchiveData(referenceYear, params.origin);
    if (!cachedData.eligibleAudioKeys.has(normalizedKey)) {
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
      isPrivateCache,
    };
  }

  async getEpisodeArtwork(params: {
    readonly key: string;
    readonly origin: string;
    readonly token: string | null;
    readonly authenticatedUserEmail: string | null;
    readonly rangeHeader: string | null;
  }): Promise<PodcastAudioResult> {
    const { isPrivateCache } = await this.assertReadAccess({
      origin: params.origin,
      token: params.token,
      authenticatedUserEmail: params.authenticatedUserEmail,
      resourceLabel: 'podcast episode artwork',
    });

    const normalizedKey = normalizePodcastMediaKey(params.key);
    if (!normalizedKey) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Podcast episode artwork was not found.');
    }

    const referenceYear = resolveFeedReferenceYear(this.siteConfig, this.clock);
    const cachedData = await this.loadCachedArchiveData(referenceYear, params.origin);
    if (!cachedData.eligibleArtworkKeys.has(normalizedKey)) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Podcast episode artwork was not found.');
    }

    const mediaResult = await this.mediaService.getMedia({
      prefix: 'media',
      key: normalizedKey,
      rangeHeader: params.rangeHeader,
    });

    const normalizedMime = mediaResult.object.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
    if (!ALLOWED_PODCAST_ARTWORK_MIMES.has(normalizedMime)) {
      if (mediaResult.object.body instanceof ReadableStream) {
        void mediaResult.object.body.cancel().catch(() => {});
      }
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Podcast episode artwork was not found.');
    }

    return {
      status: mediaResult.status,
      object: mediaResult.object,
      isPrivateCache,
    };
  }

  async getEpisodeChapters(params: {
    readonly episodeId: string;
    readonly origin: string;
    readonly token: string | null;
    readonly authenticatedUserEmail: string | null;
  }): Promise<PodcastChaptersResult> {
    const { verifiedToken, isPrivateCache } = await this.assertReadAccess({
      origin: params.origin,
      token: params.token,
      authenticatedUserEmail: params.authenticatedUserEmail,
      resourceLabel: 'podcast chapters',
    });

    const referenceYear = resolveFeedReferenceYear(this.siteConfig, this.clock);
    const cachedData = await this.loadCachedArchiveData(referenceYear, params.origin);
    const chapters = cachedData.chaptersByEpisodeId.get(params.episodeId);
    if (!chapters) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Podcast chapters were not found.');
    }

    const document = serializePodcastChaptersJson(chapters, {
      siteOrigin: params.origin,
      token: verifiedToken,
    });

    return {
      body: JSON.stringify(document),
      isPrivateCache,
    };
  }

  async getEpisodeTranscript(params: {
    readonly episodeId: string;
    readonly format: 'vtt' | 'plain';
    readonly origin: string;
    readonly token: string | null;
    readonly authenticatedUserEmail: string | null;
  }): Promise<PodcastTranscriptResult> {
    const { isPrivateCache } = await this.assertReadAccess({
      origin: params.origin,
      token: params.token,
      authenticatedUserEmail: params.authenticatedUserEmail,
      resourceLabel: 'podcast transcript',
    });

    const referenceYear = resolveFeedReferenceYear(this.siteConfig, this.clock);
    const cachedData = await this.loadCachedArchiveData(referenceYear, params.origin);
    const transcript = cachedData.transcriptsByEpisodeId.get(params.episodeId);
    if (!transcript || transcript.format !== params.format) {
      throw new KinloomHttpError(404, 'NOT_FOUND', 'Podcast transcript was not found.');
    }

    return {
      contentType: transcript.format === 'vtt' ? 'text/vtt; charset=utf-8' : 'text/plain; charset=utf-8',
      body: transcript.content,
      isPrivateCache,
    };
  }
}
