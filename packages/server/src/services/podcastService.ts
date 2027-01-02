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
  buildDocumentaryChapterRecords,
  buildDocumentaryWebVtt,
  buildPodcastArtworkUrl,
  type Clock,
  type DocumentaryStory,
  DocumentaryStorySchema,
  type EntityReadStore,
  extractCollectionsFromEntityRows,
  fastLocaleCompare,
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
  type RevisionLogStore,
  renderPodcastArtworkSvg,
  resolveAudioMimeTypeFromPath,
  resolveBrandSpec,
  resolveEligiblePodcastSources,
  type StoredMediaObject,
  StoryManifestSchema,
  scrubLivingNames,
  serializePodcastChaptersJson,
  serializePodcastFeedXml,
  stripMarkdownToPlainText,
} from '@kinloom/core';
import { sha256Hex } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import type { OgImageCache, OgImageRasterizer } from '../http/pluginLifecycle.js';
import {
  assertFeedReadAccess,
  buildPrivacyCacheKey,
  type ConditionalFeedResult,
  checkFeedNotModified,
  createFeedRevisionCache,
  createFeedTokenErrors,
  createFeedTokenLifecycle,
  type FeedReadAccessResult,
  type FeedRevisionCache,
  type FeedTokenLifecycle,
  parseCommaSeparatedEnumFilter,
  resolveFeedReferenceYear,
  resolveRepositoryCacheIdentity,
  stripTrailingSlashes,
} from './feedHelpers.js';
import { findMediaBlobsLinkedToLiving, type MediaService } from './mediaService.js';
import { computeOgBrandConfigHash, DEFAULT_OG_RASTERIZE_TIMEOUT_MS } from './ogImageHelpers.js';
import { signPodcastToken, verifyPodcastToken } from './podcastToken.js';

const sharedContentAddressedAudioSizeCaches = new WeakMap<object, Map<string, number>>();
const sharedPodcastArtworkPngCaches = new WeakMap<object, Map<string, Uint8Array>>();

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

export type PodcastFeedResult = ConditionalFeedResult;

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
const MAX_PODCAST_DESCRIPTION_LENGTH = 1000;

function parsePodcastSortableTimestamp(iso: string | undefined): number {
  if (!iso) {
    return 0;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function truncatePodcastDescription(scrubbed: string): string {
  if (scrubbed.length <= MAX_PODCAST_DESCRIPTION_LENGTH) {
    return scrubbed;
  }
  return `${scrubbed.slice(0, MAX_PODCAST_DESCRIPTION_LENGTH - 1).trimEnd()}…`;
}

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
  private readonly contentAddressedAudioSizeCache: Map<string, number>;
  private readonly artworkCacheKey: string;
  private readonly repoCacheIdentity: object;

  constructor(deps: PodcastServiceDeps) {
    this.repository = deps.repository;
    this.mediaService = deps.mediaService;
    this.clock = deps.clock;
    this.siteConfig = deps.siteConfig;
    this.mode = deps.mode;
    this.assetHandler = deps.assetHandler;
    this.ogImageRasterizer = deps.ogImageRasterizer;
    this.ogImageCache = deps.ogImageCache;
    this.repoCacheIdentity = resolveRepositoryCacheIdentity(deps.repository);
    let sharedAudioSizes = sharedContentAddressedAudioSizeCaches.get(this.repoCacheIdentity);
    if (!sharedAudioSizes) {
      sharedAudioSizes = new Map<string, number>();
      sharedContentAddressedAudioSizeCaches.set(this.repoCacheIdentity, sharedAudioSizes);
    }
    this.contentAddressedAudioSizeCache = sharedAudioSizes;
    this.artworkCacheKey = `${deps.siteConfig.site.title}\0${deps.siteConfig.site.familyName}\0${deps.siteConfig.brand?.surface ?? ''}\0${deps.siteConfig.brand?.siteName ?? ''}`;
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
      cacheNamespace: `podcast:${this.mode}:${buildPrivacyCacheKey(this.siteConfig.privacy)}:${this.assetHandler ? '1' : '0'}`,
      getContextKey: (origin: string) => origin,
      loadExtra: (origin: string) => this.loadDocumentaryStories(origin),
      buildData: async ({ entities, referenceYear, extra: stories }) => {
        const collections = extractCollectionsFromEntityRows(entities, PODCAST_ENTITY_TYPES);
        // Strictly deceased/historical narrated episodes only (zero living people or living-linked narratives/stories).
        // Resolve eligible sources once and extract episodes, chapters, and transcripts in a single pass
        // so living-name pattern compilation, markdown stripping, and living-name scrubbing never run twice.
        const { livingPattern, narratives, documentaries } = resolveEligiblePodcastSources({
          people: collections.people,
          narratives: collections.narratives,
          stories,
          privacy: this.siteConfig.privacy,
          referenceYear,
        });

        const rawEpisodes: PodcastEpisode[] = [];
        const rawChaptersByEpisodeId = new Map<string, readonly PodcastChapterRecord[]>();
        const rawTranscriptsByEpisodeId = new Map<string, PodcastTranscriptRecord>();

        for (const { narrative, audioMeta, kind, subjectPerson } of narratives) {
          const rawTitle = narrative.title.trim();
          const title = livingPattern ? scrubLivingNames(rawTitle, livingPattern) : rawTitle;

          const plainBody = stripMarkdownToPlainText(narrative.body_md);
          const scrubbedBody = plainBody
            ? livingPattern
              ? scrubLivingNames(plainBody, livingPattern)
              : plainBody
            : '';
          const trimmedTranscript = scrubbedBody.trim();
          const transcriptFormat = trimmedTranscript.length > 0 ? 'plain' : null;
          if (trimmedTranscript.length > 0) {
            rawTranscriptsByEpisodeId.set(narrative.id, {
              format: 'plain',
              content: trimmedTranscript,
            });
          }

          const rawSummary = narrative.summary?.trim();
          const scrubbedDescription = rawSummary
            ? livingPattern
              ? scrubLivingNames(rawSummary, livingPattern)
              : rawSummary
            : scrubbedBody;
          const description = truncatePodcastDescription(scrubbedDescription);

          const canonicalPath = subjectPerson
            ? `/person/${encodeURIComponent(subjectPerson.slug)}`
            : `/stories/${encodeURIComponent(narrative.slug)}`;

          const artworkMediaKey = subjectPerson?.portrait_url
            ? normalizePodcastMediaKey(subjectPerson.portrait_url)
            : null;

          rawEpisodes.push({
            guid: `kinloom:podcast:${narrative.id}:${audioMeta.mediaKey}`,
            narrativeId: narrative.id,
            narrativeSlug: narrative.slug,
            kind,
            title,
            description,
            author: subjectPerson?.full_name.trim() || null,
            canonicalPath,
            mediaKey: audioMeta.mediaKey,
            mimeType: audioMeta.mimeType,
            sizeBytes: audioMeta.sizeBytes,
            durationSeconds: audioMeta.durationSeconds ?? null,
            pubDateIso: narrative.updated_at?.trim() || null,
            artworkMediaKey,
            hasChapters: false,
            transcriptFormat,
          });
        }

        for (const { story, mediaKey, subjectPerson } of documentaries) {
          const rawTitle = story.title.trim();
          const title = livingPattern ? scrubLivingNames(rawTitle, livingPattern) : rawTitle;
          const rawSummary = story.summary.trim();
          const scrubbedSummary = livingPattern ? scrubLivingNames(rawSummary, livingPattern) : rawSummary;
          const description = truncatePodcastDescription(scrubbedSummary);
          const rawAuthor = subjectPerson?.full_name.trim() || story.author?.trim() || '';
          const author = rawAuthor
            ? (livingPattern ? scrubLivingNames(rawAuthor, livingPattern).trim() : rawAuthor) || null
            : null;
          const durationSeconds =
            typeof story.audio?.durationMs === 'number' &&
            Number.isFinite(story.audio.durationMs) &&
            story.audio.durationMs > 0
              ? Math.round(story.audio.durationMs / 1000)
              : null;

          let artworkMediaKey: string | null = null;
          for (const beat of story.beats) {
            if (beat.media?.asset) {
              const normalized = normalizePodcastMediaKey(beat.media.asset);
              if (normalized) {
                artworkMediaKey = normalized;
                break;
              }
            }
          }
          if (!artworkMediaKey && subjectPerson?.portrait_url) {
            artworkMediaKey = normalizePodcastMediaKey(subjectPerson.portrait_url);
          }

          const chapters = buildDocumentaryChapterRecords(story, livingPattern);
          if (chapters.length > 0) {
            rawChaptersByEpisodeId.set(story.id, chapters);
          }
          const vtt = buildDocumentaryWebVtt(story, livingPattern);
          if (vtt) {
            rawTranscriptsByEpisodeId.set(story.id, {
              format: 'vtt',
              content: vtt,
            });
          }

          rawEpisodes.push({
            guid: `kinloom:podcast:story:${story.id}:${mediaKey}`,
            narrativeId: story.id,
            narrativeSlug: story.slug,
            kind: 'documentary',
            title,
            description,
            author,
            canonicalPath: `/stories/${encodeURIComponent(story.slug)}`,
            mediaKey,
            mimeType: resolveAudioMimeTypeFromPath(mediaKey),
            sizeBytes: 0,
            durationSeconds,
            pubDateIso: story.publishedAt?.trim() || null,
            artworkMediaKey,
            hasChapters: story.beats.length > 0,
            transcriptFormat: vtt !== null ? 'vtt' : null,
          });
        }

        rawEpisodes.sort((a, b) => {
          const timeDiff =
            parsePodcastSortableTimestamp(b.pubDateIso ?? undefined) -
            parsePodcastSortableTimestamp(a.pubDateIso ?? undefined);
          if (timeDiff !== 0) {
            return timeDiff;
          }
          return fastLocaleCompare(a.narrativeId, b.narrativeId);
        });

        const extractedExtras = {
          chaptersByEpisodeId: rawChaptersByEpisodeId,
          transcriptsByEpisodeId: rawTranscriptsByEpisodeId,
        };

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

  private assertReadAccess(params: {
    readonly origin: string;
    readonly token: string | null;
    readonly authenticatedUserEmail: string | null;
    readonly resourceLabel: string;
  }): Promise<FeedReadAccessResult> {
    return assertFeedReadAccess({
      ...params,
      mode: this.mode,
      feedLabel: 'podcast',
      verifyToken: (input) => this.verifyFeedToken(input),
    });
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

    const notModified = checkFeedNotModified({
      ifNoneMatch: params.ifNoneMatch,
      etag,
      headRevisionId,
      isPrivateCache,
    });
    if (notModified) {
      return notModified;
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
      let artworkMap = sharedPodcastArtworkPngCaches.get(this.repoCacheIdentity);
      const cachedArtwork = artworkMap?.get(this.artworkCacheKey);
      if (cachedArtwork) {
        return {
          status: 'png',
          bytes: cachedArtwork,
          isPrivateCache,
        };
      }
      const cacheKey = `podcast-artwork-v1-${computeOgBrandConfigHash(this.siteConfig)}`;
      if (this.ogImageCache) {
        try {
          const cached = await this.ogImageCache.get(cacheKey);
          if (cached && isValidPngBytes(cached)) {
            if (!artworkMap) {
              artworkMap = new Map();
              sharedPodcastArtworkPngCaches.set(this.repoCacheIdentity, artworkMap);
            }
            artworkMap.set(this.artworkCacheKey, cached);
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
          if (!artworkMap) {
            artworkMap = new Map();
            sharedPodcastArtworkPngCaches.set(this.repoCacheIdentity, artworkMap);
          }
          artworkMap.set(this.artworkCacheKey, bytes);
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
