import {
  buildSitemapXml,
  collectLivingNames,
  compileLivingNamePattern,
  DEFAULT_PUBLIC_SITEMAP_ROUTES,
  type DocumentaryStory,
  type EntityLookupKey,
  entityLookupCompositeKey,
  extractCollectionsFromEntityRows,
  extractPodcastEpisodes,
  fastLocaleCompare,
  isLivingOnlyNarrative,
  isPersonPubliclyIndexable,
  type KinloomSiteConfig,
  type Narrative,
  type NonKinshipEntityType,
  type RawPerson,
  resolveBrandSpec,
  resolveSeoCanonicalOrigin,
  type SpecialtyStory,
  SpecialtyStorySchema,
  type StoredEntityRecord,
  type StoryManifest,
  StoryManifestSchema,
  scrubLivingNames,
} from '@kinloom/core';
import { matchesIfNoneMatch, sha256Hex } from '../../crypto.js';
import { resolveRepositoryCacheIdentity } from '../../services/feedHelpers.js';
import type { KinloomServerPlugin, KinloomServerPorts } from '../pluginLifecycle.js';

const SITEMAP_ENTITY_TYPES: readonly NonKinshipEntityType[] = ['person', 'place', 'event', 'narrative'];
const SAFE_STORY_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;

interface CachedSitemapEntry {
  readonly key: string;
  readonly headRevisionId: number;
  readonly xml: string;
  readonly etag: string;
}

export interface PublicSeoRouteHandlerDeps {
  readonly siteConfig: KinloomSiteConfig;
  readonly ports: KinloomServerPorts;
  readonly mode: 'private' | 'public';
  readonly plugins: readonly KinloomServerPlugin[];
  readonly enabledServerPluginIds: readonly string[];
  readonly onPluginError?: ((pluginId: string, error: unknown) => void) | undefined;
}

/**
 * Pre-authentication handler serving `/robots.txt` and `/sitemap.xml`.
 *
 * Living-person privacy boundary: reads raw entity rows from `ports.repository`
 * and applies `isPersonPubliclyIndexable`, `isLivingOnlyNarrative`, and
 * living-name scrubbing (`collectLivingNames` / `compileLivingNamePattern` /
 * `scrubLivingNames`) before emitting public sitemap URLs. In `private` mode,
 * `/robots.txt` disallows all crawlers and `/sitemap.xml` returns 404.
 */
const sharedSitemapCaches = new WeakMap<object, CachedSitemapEntry>();

export function createPublicSeoRouteHandler(
  deps: PublicSeoRouteHandlerDeps
): (params: { request: Request; url: URL; pathname: string; method: string }) => Promise<Response | null> {
  const { siteConfig, ports, mode, plugins, enabledServerPluginIds, onPluginError } = deps;
  const brandSpec = resolveBrandSpec(siteConfig);
  const sitemapIncludesBooks =
    enabledServerPluginIds.includes('kinloom-book-publishing') || Boolean(siteConfig.book);
  const sitemapPlugins = plugins.filter((plugin) => typeof plugin.listPublicSitemapRoutes === 'function');
  const repoCacheKey = resolveRepositoryCacheIdentity(ports.repository);

  async function loadStoriesManifestForSitemap(
    origin: string
  ): Promise<{ readonly manifest: StoryManifest; readonly watermark: string } | null> {
    const assetHandler = ports.assetHandler;
    if (!assetHandler) {
      return null;
    }
    try {
      const manifestUrl = new URL('/stories/stories-manifest.json', origin);
      const manifestRes = await assetHandler.fetch(new Request(manifestUrl.toString(), { method: 'GET' }));
      if (!manifestRes.ok) {
        await manifestRes.body?.cancel().catch(() => undefined);
        return null;
      }
      const rawText = await manifestRes.text();
      const rawManifest: unknown = JSON.parse(rawText);
      const parsedManifest = StoryManifestSchema.safeParse(rawManifest);
      if (!parsedManifest.success) {
        return null;
      }
      const watermark = (await sha256Hex(rawText)).slice(0, 12);
      return { manifest: parsedManifest.data, watermark };
    } catch {
      return null;
    }
  }

  async function resolvePublicStorySitemapRoutes(params: {
    readonly manifest: StoryManifest;
    readonly origin: string;
    readonly people: readonly RawPerson[];
    readonly narratives: readonly Narrative[];
    readonly refYear: number;
  }): Promise<{
    readonly routes: readonly string[];
    readonly documentaryStories: readonly DocumentaryStory[];
  }> {
    const assetHandler = ports.assetHandler;
    if (!assetHandler || params.manifest.stories.length === 0) {
      return { routes: [], documentaryStories: [] };
    }

    const validEntries = params.manifest.stories.filter((entry) =>
      SAFE_STORY_SLUG_PATTERN.test(entry.slug.trim())
    );
    if (validEntries.length === 0) {
      return { routes: [], documentaryStories: [] };
    }

    const loadedStories = await Promise.all(
      validEntries.map(async (entry): Promise<SpecialtyStory | null> => {
        try {
          const slug = entry.slug.trim();
          const storyUrl = new URL(`/stories/${encodeURIComponent(slug)}.story.json`, params.origin);
          const res = await assetHandler.fetch(new Request(storyUrl.toString(), { method: 'GET' }));
          if (!res.ok) {
            await res.body?.cancel().catch(() => undefined);
            return null;
          }
          const rawStory: unknown = await res.json();
          const parsedStory = SpecialtyStorySchema.safeParse(rawStory);
          return parsedStory.success ? parsedStory.data : null;
        } catch {
          return null;
        }
      })
    );

    const livingPersonIds = new Set<string>();
    const effectiveLivingPeople: RawPerson[] = [];
    const activePeopleById = new Map<string, RawPerson>();
    const activePeopleBySlug = new Map<string, RawPerson>();
    for (const person of params.people) {
      activePeopleById.set(person.id, person);
      const trimmedSlug = person.slug?.trim();
      if (trimmedSlug) {
        activePeopleBySlug.set(trimmedSlug, person);
      }
      if (!isPersonPubliclyIndexable(person, siteConfig.privacy, params.refYear)) {
        livingPersonIds.add(person.id);
        if (trimmedSlug) {
          livingPersonIds.add(trimmedSlug);
        }
        effectiveLivingPeople.push({ ...person, is_living: true });
      }
    }

    const livingNames = effectiveLivingPeople.length > 0 ? collectLivingNames(effectiveLivingPeople) : [];
    const livingNamePattern = livingNames.length > 0 ? compileLivingNamePattern(livingNames) : null;
    const caseInsensitiveLivingPattern = livingNamePattern
      ? new RegExp(livingNamePattern.source, 'giu')
      : null;
    const livingSlugNeedles = livingNames
      .map((name) =>
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim()
      )
      .filter((normalized) => normalized.length >= 3)
      .map((normalized) => ` ${normalized} `);

    const activeNarrativesById = new Map<string, Narrative>();
    const activeNarrativesBySlug = new Map<string, Narrative>();
    for (const narrative of params.narratives) {
      activeNarrativesById.set(narrative.id, narrative);
      const trimmedSlug = narrative.slug?.trim();
      if (trimmedSlug) {
        activeNarrativesBySlug.set(trimmedSlug, narrative);
      }
    }

    interface SitemapStoryCandidate {
      readonly safeSlug: string;
      readonly story: SpecialtyStory;
      readonly narrativeLookupKey: string | null;
      readonly personLookupKey: string | null;
    }

    const candidates: SitemapStoryCandidate[] = [];
    const lookupKeys: EntityLookupKey[] = [];
    const seenLookupKeys = new Set<string>();
    const confirmedSlugs = new Set<string>();

    const addLookupKey = (entityType: 'narrative' | 'person', entityId: string): string => {
      const composite = entityLookupCompositeKey(entityType, entityId);
      if (!seenLookupKeys.has(composite)) {
        seenLookupKeys.add(composite);
        lookupKeys.push({ entityType, entityId });
      }
      return composite;
    };

    for (const story of loadedStories) {
      if (!story) {
        continue;
      }
      const safeSlug = story.slug.trim();
      if (!safeSlug || confirmedSlugs.has(safeSlug) || !SAFE_STORY_SLUG_PATTERN.test(safeSlug)) {
        continue;
      }

      const matchingNarrative =
        activeNarrativesById.get(story.id) ?? activeNarrativesBySlug.get(safeSlug) ?? null;
      if (matchingNarrative) {
        if (
          (matchingNarrative.subject_person_id && livingPersonIds.has(matchingNarrative.subject_person_id)) ||
          isLivingOnlyNarrative(matchingNarrative, livingPersonIds) ||
          matchingNarrative.person_ids.some((pid) => livingPersonIds.has(pid))
        ) {
          continue;
        }
      }

      if (livingPersonIds.has(story.personId)) {
        continue;
      }
      const storyPerson =
        activePeopleById.get(story.personId) ?? activePeopleBySlug.get(story.personId) ?? null;
      if (storyPerson && !isPersonPubliclyIndexable(storyPerson, siteConfig.privacy, params.refYear)) {
        continue;
      }

      const safeTitle = story.title.trim();
      if (!safeTitle) {
        continue;
      }
      if (livingSlugNeedles.length > 0) {
        const normalizedSlug = ` ${safeSlug
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim()} `;
        if (livingSlugNeedles.some((needle) => normalizedSlug.includes(needle))) {
          continue;
        }
      }
      if (caseInsensitiveLivingPattern) {
        caseInsensitiveLivingPattern.lastIndex = 0;
        if (caseInsensitiveLivingPattern.test(safeSlug.replaceAll(/[-_]+/g, ' '))) {
          continue;
        }
      }
      if (livingNamePattern && scrubLivingNames(safeTitle, livingNamePattern) !== safeTitle) {
        continue;
      }

      const narrativeLookupKey = matchingNarrative ? null : addLookupKey('narrative', story.id);
      const personLookupKey = storyPerson ? null : addLookupKey('person', story.personId);
      if (narrativeLookupKey === null && personLookupKey === null) {
        confirmedSlugs.add(safeSlug);
      }
      candidates.push({ safeSlug, story, narrativeLookupKey, personLookupKey });
    }

    if (candidates.length === 0) {
      return { routes: [], documentaryStories: [] };
    }

    let prefetchedRecords: Map<string, StoredEntityRecord | null> | null = null;
    if (lookupKeys.length > 0) {
      if (ports.repository.getEntitiesBatch) {
        prefetchedRecords = await ports.repository.getEntitiesBatch(lookupKeys);
      } else {
        const rows = await Promise.all(
          lookupKeys.map((key) => ports.repository.getEntity(key.entityType, key.entityId))
        );
        prefetchedRecords = new Map<string, StoredEntityRecord | null>();
        for (const [index, key] of lookupKeys.entries()) {
          prefetchedRecords.set(entityLookupCompositeKey(key.entityType, key.entityId), rows[index] ?? null);
        }
      }
    }

    const publicSlugs: string[] = [];
    const documentaryStories: DocumentaryStory[] = [];
    const seenSlugs = new Set<string>();
    for (const candidate of candidates) {
      if (seenSlugs.has(candidate.safeSlug)) {
        continue;
      }
      if (
        (candidate.narrativeLookupKey !== null &&
          prefetchedRecords?.get(candidate.narrativeLookupKey)?.deleted_at) ||
        (candidate.personLookupKey !== null && prefetchedRecords?.get(candidate.personLookupKey)?.deleted_at)
      ) {
        continue;
      }
      seenSlugs.add(candidate.safeSlug);
      publicSlugs.push(candidate.safeSlug);
      if (candidate.story.format === 'documentary') {
        documentaryStories.push(candidate.story);
      }
    }

    if (publicSlugs.length === 0) {
      return { routes: [], documentaryStories: [] };
    }
    publicSlugs.sort(fastLocaleCompare);
    return {
      routes: ['/stories', ...publicSlugs.map((slug) => `/stories/${encodeURIComponent(slug)}`)],
      documentaryStories,
    };
  }

  return async ({ request, url, pathname, method }) => {
    if (pathname === '/robots.txt' && (method === 'GET' || method === 'HEAD')) {
      const headOnly = method === 'HEAD';
      if (mode === 'private') {
        return new Response(headOnly ? null : 'User-agent: *\nDisallow: /\n', {
          status: 200,
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'public, max-age=3600',
          },
        });
      }
      if (ports.assetHandler) {
        const assetResponse = await ports.assetHandler.fetch(request);
        const contentType = assetResponse.headers.get('content-type')?.toLowerCase() ?? '';
        const isHtml = contentType.includes('text/html');
        if (assetResponse.status === 304) {
          return new Response(null, {
            status: 304,
            statusText: assetResponse.statusText,
            headers: new Headers(assetResponse.headers),
          });
        }
        if (assetResponse.ok && !isHtml) {
          const headers = new Headers(assetResponse.headers);
          headers.set('content-type', 'text/plain; charset=utf-8');
          if (!headers.has('cache-control')) {
            headers.set('cache-control', 'public, max-age=3600');
          }
          return new Response(headOnly ? null : assetResponse.body, {
            status: assetResponse.status,
            statusText: assetResponse.statusText,
            headers,
          });
        }
      }
      const canonicalOrigin = resolveSeoCanonicalOrigin(brandSpec.canonicalUrl, url.origin) ?? url.origin;
      return new Response(
        headOnly ? null : `User-agent: *\nAllow: /\nSitemap: ${canonicalOrigin}/sitemap.xml\n`,
        {
          status: 200,
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'public, max-age=3600',
          },
        }
      );
    }

    if (pathname === '/sitemap.xml' && (method === 'GET' || method === 'HEAD')) {
      const headOnly = method === 'HEAD';
      if (mode === 'private') {
        return new Response(headOnly ? null : 'Not Found', {
          status: 404,
          headers: {
            'content-type': 'text/plain; charset=utf-8',
            'cache-control': 'no-store',
          },
        });
      }
      const canonicalOrigin = resolveSeoCanonicalOrigin(brandSpec.canonicalUrl, url.origin) ?? url.origin;
      const headRevisionId = await ports.repository.getHeadRevisionId();
      const refYear = siteConfig.privacy.referenceYear ?? ports.clock.currentYear();

      const pluginRoutes: string[] = [];
      const pluginWatermarks: string[] = [];
      if (sitemapPlugins.length > 0) {
        const pluginResults = await Promise.all(
          sitemapPlugins.map(async (plugin) => {
            try {
              const pluginDb =
                plugin.databaseNamespace && ports.pluginDatabaseFactory
                  ? ports.pluginDatabaseFactory.forPlugin(plugin.id, plugin.databaseNamespace)
                  : undefined;
              const result = await plugin.listPublicSitemapRoutes?.({
                ports,
                siteConfig,
                mode,
                clock: ports.clock,
                ...(pluginDb ? { pluginDb } : {}),
              });
              return result ? { pluginId: plugin.id, result } : null;
            } catch (err) {
              onPluginError?.(plugin.id, err);
              return null;
            }
          })
        );
        for (const item of pluginResults) {
          if (!item) {
            continue;
          }
          pluginWatermarks.push(`${item.pluginId}=${item.result.watermark}`);
          for (const routePath of item.result.routes) {
            const trimmed = routePath.trim();
            if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('..')) {
              pluginRoutes.push(trimmed);
            }
          }
        }
      }

      const storiesManifestInfo = await loadStoriesManifestForSitemap(url.origin);
      const storiesWatermarkSuffix = storiesManifestInfo ? `:s=${storiesManifestInfo.watermark}` : '';
      const pluginWatermarkSuffix = pluginWatermarks.length > 0 ? `:p=${pluginWatermarks.join(';')}` : '';
      const cacheKey = `${headRevisionId}:${canonicalOrigin}:${refYear}:${sitemapIncludesBooks ? '1' : '0'}${pluginWatermarkSuffix}${storiesWatermarkSuffix}`;
      const etag = `"sitemap-r${headRevisionId}-${(await sha256Hex(cacheKey)).slice(0, 12)}"`;
      const cacheControl = 'public, max-age=300, must-revalidate';

      if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) {
        return new Response(null, {
          status: 304,
          headers: {
            etag,
            'cache-control': cacheControl,
          },
        });
      }

      let xml: string;
      let responseEtag = etag;
      const existingCachedSitemap = sharedSitemapCaches.get(repoCacheKey) ?? null;
      if (existingCachedSitemap && existingCachedSitemap.key === cacheKey) {
        xml = existingCachedSitemap.xml;
        responseEtag = existingCachedSitemap.etag;
      } else {
        // Build independently per request; never share I/O Promises across requests (Cloudflare Error 1101).
        const loaded =
          typeof ports.repository.loadActiveEntitiesByTypes === 'function'
            ? await ports.repository.loadActiveEntitiesByTypes(SITEMAP_ENTITY_TYPES)
            : await ports.repository.loadActiveSnapshot();
        const effectiveHeadRevisionId = loaded.head_revision_id;
        const effectiveKey =
          effectiveHeadRevisionId === headRevisionId
            ? cacheKey
            : `${effectiveHeadRevisionId}:${canonicalOrigin}:${refYear}:${sitemapIncludesBooks ? '1' : '0'}${pluginWatermarkSuffix}${storiesWatermarkSuffix}`;
        const effectiveEtag =
          effectiveKey === cacheKey
            ? etag
            : `"sitemap-r${effectiveHeadRevisionId}-${(await sha256Hex(effectiveKey)).slice(0, 12)}"`;
        const collections = extractCollectionsFromEntityRows(loaded.entities, SITEMAP_ENTITY_TYPES);
        const storySitemapData = storiesManifestInfo
          ? await resolvePublicStorySitemapRoutes({
              manifest: storiesManifestInfo.manifest,
              origin: url.origin,
              people: collections.people,
              narratives: collections.narratives,
              refYear,
            })
          : { routes: [], documentaryStories: [] };
        const publicPodcastEpisodes = extractPodcastEpisodes({
          people: collections.people,
          narratives: collections.narratives,
          stories: storySitemapData.documentaryStories,
          privacy: siteConfig.privacy,
          referenceYear: refYear,
        });
        const sitemapIncludesPodcast = publicPodcastEpisodes.length > 0;
        const publicRoutes = [
          ...DEFAULT_PUBLIC_SITEMAP_ROUTES,
          ...(sitemapIncludesBooks ? ['/books'] : []),
          ...(sitemapIncludesPodcast ? ['/podcast'] : []),
          ...pluginRoutes,
          ...storySitemapData.routes,
        ];
        const builtXml = buildSitemapXml({
          siteConfig,
          canonicalOrigin,
          publicRoutes,
          includeBooksRoute: sitemapIncludesBooks,
          includePodcastRoute: sitemapIncludesPodcast,
          people: collections.people,
          places: collections.places,
          events: collections.events,
          narratives: collections.narratives,
          referenceYear: refYear,
        });
        const entry: CachedSitemapEntry = {
          key: effectiveKey,
          headRevisionId: effectiveHeadRevisionId,
          xml: builtXml,
          etag: effectiveEtag,
        };
        const latestCached = sharedSitemapCaches.get(repoCacheKey) ?? null;
        if (latestCached === null || effectiveHeadRevisionId >= latestCached.headRevisionId) {
          sharedSitemapCaches.set(repoCacheKey, entry);
        }
        xml = entry.xml;
        responseEtag = entry.etag;
      }

      return new Response(headOnly ? null : xml, {
        status: 200,
        headers: {
          'content-type': 'application/xml; charset=utf-8',
          etag: responseEtag,
          'cache-control': cacheControl,
        },
      });
    }

    return null;
  };
}
