import {
  type AssetHandler,
  type Clock,
  formatBookOgFormatLabel,
  formatDeceasedLifespan,
  isOgPersonRedacted,
  type KinloomSiteConfig,
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  type MediaStore,
  type OgMediaMetadataInput,
  type OgStoryMetadataInput,
  type Place,
  type RawPerson,
  renderOgCardSvg,
  resolveBrandSpec,
  resolveRouteOgMetadata,
} from '@kinloom/core';
import {
  MAX_OG_VIGNETTE_BYTES,
  normalizeVignetteCandidateKeys,
  resolveFirstValidVignetteFromCandidates,
  resolveVignetteDataUri,
} from '../../../services/ogImageHelpers.js';
import {
  lookupOgPersonEntity,
  type OgEntityStore,
  resolvePluginOgContentForRoute,
  resolveSafePlaceForOg,
  resolveSafeStoryForOg,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
} from '../../ogContentResolvers.js';
import { resolveSafeMediaForOg } from '../../ogMediaResolver.js';
import type {
  KinloomServerPlugin,
  KinloomServerPorts,
  ResolvedPluginOgContent,
} from '../../pluginLifecycle.js';
import {
  renderEvidenceOgCardSvg,
  renderGenericRecipesCardSvg,
  renderKinshipOgCardSvg,
  renderMapOgCardSvg,
  renderSiteCardSvg,
  renderStaticSectionCardSvg,
  renderTimeOgCardSvg,
  renderTreeOgCardSvg,
} from './ogExplorerCards.js';
import type {
  DynamicOgRequestOptions,
  ParsedDynamicOgPath,
  PrefetchedOgEntities,
  ResolvedOgCardSvg,
} from './ogPathAndCache.js';
import {
  resolveBookCoverVignetteDataUri,
  resolvePersonPortraitVignetteDataUri,
  resolveStoryVignetteDataUri,
} from './ogVignettePrivacy.js';

function formatPlaceTypeBadge(placeType: Place['place_type']): string {
  switch (placeType) {
    case 'country':
      return 'Country';
    case 'state':
      return 'State';
    case 'county':
      return 'County';
    case 'town':
      return 'Town & Settlement';
    case 'homestead':
      return 'Homestead';
  }
}

export async function renderStoryOgCardSvg(params: {
  slug: string;
  prefetchedStory?: OgStoryMetadataInput | null | undefined;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  assetHandler?: AssetHandler | undefined;
  origin: string;
  refYear?: number | undefined;
}): Promise<ResolvedOgCardSvg> {
  const { slug, prefetchedStory, siteConfig, repository, mediaStore, assetHandler, origin, refYear } = params;
  const story =
    prefetchedStory !== undefined
      ? prefetchedStory
      : await (async () => {
          const resolvedStory = await resolveSafeStoryForOg({
            slug,
            assetHandler,
            origin,
            entityStore: repository,
            siteConfig,
            referenceYear: refYear,
          });
          return resolvedStory.status === 'ok' ? resolvedStory.story : null;
        })();
  if (!story) {
    return { svg: renderSiteCardSvg(siteConfig), renderSvgWithoutVignette: null };
  }
  const spec = resolveBrandSpec(siteConfig);
  const storyTitle = story.title.trim() || 'Family Story';
  const subtitle = story.summary?.trim() || 'Illustrated family narrative';
  const vignette = await resolveStoryVignetteDataUri({
    story,
    siteConfig,
    repository,
    mediaStore,
    assetHandler,
    origin,
    refYear,
  });
  const baseCardOptions = {
    kicker: `${spec.title} · Story`,
    title: storyTitle,
    subtitle,
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
    vignetteAlign: vignette?.align ?? ('center' as const),
  };
  return {
    svg: renderOgCardSvg({
      ...baseCardOptions,
      ...(vignette ? { vignetteDataUri: vignette.dataUri } : {}),
    }),
    renderSvgWithoutVignette: vignette ? () => renderOgCardSvg(baseCardOptions) : null,
  };
}

export async function renderRecipeOgCardSvg(params: {
  slug: string;
  prefetchedRecipe?: ResolvedPluginOgContent | null | undefined;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  plugins?: readonly KinloomServerPlugin[] | undefined;
  ports?: KinloomServerPorts | undefined;
  mode: 'private' | 'public';
  clock?: Clock | undefined;
  refYear?: number | undefined;
}): Promise<ResolvedOgCardSvg> {
  const { slug, prefetchedRecipe, siteConfig, repository, mediaStore, plugins, ports, mode, clock, refYear } =
    params;
  const resolvedRecipe =
    prefetchedRecipe !== undefined
      ? prefetchedRecipe
      : await resolvePluginOgContentForRoute({
          kind: 'recipe',
          slug,
          plugins,
          ports,
          siteConfig,
          mode,
          clock,
        });
  if (!resolvedRecipe || resolvedRecipe.attributedPersonRedacted) {
    return { svg: renderGenericRecipesCardSvg(siteConfig), renderSvgWithoutVignette: null };
  }

  let attributedPersonRedacted = false;
  let safeAttribution = resolvedRecipe.attributedPersonName?.trim() || null;
  const attributedPerson =
    resolvedRecipe.attributedPerson ??
    (resolvedRecipe.attributedPersonId
      ? await lookupOgPersonEntity(repository, resolvedRecipe.attributedPersonId)
      : null);
  if (attributedPerson && isOgPersonRedacted(attributedPerson, siteConfig.privacy, refYear)) {
    attributedPersonRedacted = true;
    safeAttribution = null;
  }
  if (attributedPersonRedacted) {
    return { svg: renderGenericRecipesCardSvg(siteConfig), renderSvgWithoutVignette: null };
  }

  const spec = resolveBrandSpec(siteConfig);
  const recipeTitle = resolvedRecipe.title.trim() || 'Family Recipe';
  const summary = resolvedRecipe.summary?.trim();
  const subtitle = summary
    ? summary
    : safeAttribution
      ? `Heirloom recipe from ${safeAttribution}`
      : 'Heirloom family recipe';
  const vignetteDataUri = await resolveVignetteDataUri(
    resolvedRecipe.coverMediaKey,
    mediaStore,
    MAX_OG_VIGNETTE_BYTES,
    repository
  );
  const recipeMeta =
    [
      summary && safeAttribution ? `From ${safeAttribution}` : null,
      resolvedRecipe.sourceEra?.trim() || null,
      resolvedRecipe.course?.trim() || null,
    ]
      .filter(Boolean)
      .join(' · ') || spec.metadataLine;
  const baseCardOptions = {
    kicker: `${spec.title} · Family Recipe`,
    title: recipeTitle,
    subtitle,
    metadataLine: recipeMeta,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
    vignetteAlign: 'center' as const,
  };
  return {
    svg: renderOgCardSvg({
      ...baseCardOptions,
      ...(vignetteDataUri ? { vignetteDataUri } : {}),
    }),
    renderSvgWithoutVignette: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
  };
}

export async function renderPlaceOgCardSvg(params: {
  id: string;
  prefetchedPlace?: Place | null | undefined;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  refYear?: number | undefined;
}): Promise<ResolvedOgCardSvg> {
  const { id, prefetchedPlace, siteConfig, repository, mediaStore, refYear } = params;
  const place =
    prefetchedPlace !== undefined
      ? prefetchedPlace
      : await (async () => {
          const resolvedPlace = await resolveSafePlaceForOg({
            idOrSlug: id,
            entityStore: repository,
            siteConfig,
            referenceYear: refYear,
          });
          return resolvedPlace.status === 'ok' ? resolvedPlace.place : null;
        })();
  if (!place) {
    return { svg: renderSiteCardSvg(siteConfig), renderSvgWithoutVignette: null };
  }
  const spec = resolveBrandSpec(siteConfig);
  const placeName = place.full_name.trim() || place.name.trim() || 'Historical Place';
  const hasSummary = Boolean(place.summary?.trim());
  const subtitle = place.summary?.trim() || `${place.place_type} in ${spec.title}`;
  const vignetteDataUri = await resolveVignetteDataUri(
    place.photo_url,
    mediaStore,
    MAX_OG_VIGNETTE_BYTES,
    repository
  );
  const baseCardOptions = {
    kicker: spec.title,
    title: placeName,
    subtitle,
    metadataLine: hasSummary ? formatPlaceTypeBadge(place.place_type) : spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
    vignetteAlign: 'center' as const,
  };
  return {
    svg: renderOgCardSvg({
      ...baseCardOptions,
      ...(vignetteDataUri ? { vignetteDataUri } : {}),
    }),
    renderSvgWithoutVignette: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
  };
}

export async function renderPersonOgCardSvg(params: {
  id: string;
  prefetchedPerson?: RawPerson | null | undefined;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  refYear?: number | undefined;
}): Promise<ResolvedOgCardSvg> {
  const { id, prefetchedPerson, siteConfig, repository, mediaStore, refYear } = params;
  const person =
    prefetchedPerson !== undefined ? prefetchedPerson : await lookupOgPersonEntity(repository, id);
  const ogMeta = resolveRouteOgMetadata({
    siteConfig,
    route: { kind: 'person', id },
    person,
    ...(refYear !== undefined ? { referenceYear: refYear } : {}),
  });

  // Living or missing people strictly render the generic site-level OG card without portraits
  if (!person || ogMeta.redacted) {
    return { svg: renderSiteCardSvg(siteConfig), renderSvgWithoutVignette: null };
  }

  const spec = resolveBrandSpec(siteConfig);
  const lifespan = formatDeceasedLifespan(person);
  const vignetteDataUri = await resolvePersonPortraitVignetteDataUri(person, repository, mediaStore);
  const baseCardOptions = {
    kicker: spec.title,
    title: person.full_name.trim() || 'Historical Person',
    subtitle: lifespan,
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
    vignetteAlign: 'top' as const,
  };
  return {
    svg: renderOgCardSvg({
      ...baseCardOptions,
      ...(vignetteDataUri ? { vignetteDataUri } : {}),
    }),
    renderSvgWithoutVignette: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
  };
}

function formatMediaOgKickerLabel(kind: OgMediaMetadataInput['kind']): string {
  switch (kind) {
    case 'portrait':
      return 'Archival Portrait';
    case 'family_photo':
      return 'Family Photograph';
    case 'record_scan':
      return 'Record Scan';
    case 'headstone':
      return 'Headstone';
    case 'document_scan':
      return 'Document Scan';
    case 'milestone':
      return 'Milestone';
    case 'video_story':
      return 'Video Recording';
    case 'audio_oral_history':
      return 'Oral History';
    case 'recipe_photo':
      return 'Recipe Photograph';
  }
}

export async function renderMediaOgCardSvg(params: {
  id: string;
  calloutParam?: string | null | undefined;
  prefetchedMedia?: OgMediaMetadataInput | null | undefined;
  prefetchedVignetteCandidates?: readonly string[] | undefined;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  plugins?: readonly KinloomServerPlugin[] | undefined;
  ports?: KinloomServerPorts | undefined;
  mode: 'private' | 'public';
  clock?: Clock | undefined;
}): Promise<ResolvedOgCardSvg> {
  const {
    id,
    calloutParam,
    prefetchedMedia,
    prefetchedVignetteCandidates,
    siteConfig,
    repository,
    mediaStore,
    plugins,
    ports,
    mode,
    clock,
  } = params;

  let media: OgMediaMetadataInput | null;
  let vignetteCandidates: readonly string[];

  if (prefetchedMedia !== undefined) {
    media = prefetchedMedia;
    vignetteCandidates = prefetchedVignetteCandidates ?? [];
  } else {
    const resolved = await resolveSafeMediaForOg({
      itemId: id,
      calloutParam,
      entityStore: repository,
      siteConfig,
      clock,
      plugins,
      ports,
      mode,
    });
    if (resolved.status !== 'ok') {
      return { svg: renderSiteCardSvg(siteConfig), renderSvgWithoutVignette: null };
    }
    media = resolved.media;
    vignetteCandidates = resolved.vignetteCandidates;
  }

  if (!media) {
    return { svg: renderSiteCardSvg(siteConfig), renderSvgWithoutVignette: null };
  }

  const spec = resolveBrandSpec(siteConfig);
  const kindLabel = formatMediaOgKickerLabel(media.kind);
  const title = media.caption.trim() || kindLabel;
  const calloutLabel = media.calloutLabel?.trim() || null;
  const calloutNote = media.calloutNote?.trim() || null;
  const subtitle = calloutLabel
    ? calloutNote
      ? `${calloutLabel} — ${calloutNote}`
      : `Highlight: ${calloutLabel}`
    : media.provenance?.trim() ||
      (media.dateEdtf?.trim() ? `${kindLabel} · ${media.dateEdtf.trim()}` : spec.subtitle);
  const metadataLine =
    [media.dateEdtf?.trim() || null, media.personName?.trim() || null].filter(Boolean).join(' · ') ||
    spec.metadataLine;

  let vignetteDataUri: string | undefined;
  if (mediaStore && vignetteCandidates.length > 0) {
    const keySets: Array<readonly string[]> = [];
    for (const candidate of vignetteCandidates) {
      const keys = normalizeVignetteCandidateKeys(candidate);
      if (keys) {
        keySets.push(keys);
      }
    }
    if (keySets.length > 0) {
      vignetteDataUri = await resolveFirstValidVignetteFromCandidates(
        keySets,
        mediaStore,
        MAX_OG_VIGNETTE_BYTES
      );
    }
  }

  const baseCardOptions = {
    kicker: `${spec.title} · ${kindLabel}`,
    title,
    subtitle,
    metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
    vignetteAlign: media.kind === 'portrait' ? ('top' as const) : ('center' as const),
  };
  return {
    svg: renderOgCardSvg({
      ...baseCardOptions,
      ...(vignetteDataUri ? { vignetteDataUri } : {}),
    }),
    renderSvgWithoutVignette: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
  };
}

async function renderBooksOgCardSvg(params: {
  prefetchedBook?: ResolvedPluginOgContent | null | undefined;
  effectiveSearchParams?: URLSearchParams | undefined;
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  assetHandler?: AssetHandler | undefined;
  origin: string;
  plugins?: readonly KinloomServerPlugin[] | undefined;
  ports?: KinloomServerPorts | undefined;
  mode: 'private' | 'public';
  clock?: Clock | undefined;
}): Promise<ResolvedOgCardSvg> {
  const {
    prefetchedBook,
    effectiveSearchParams,
    siteConfig,
    repository,
    mediaStore,
    assetHandler,
    origin,
    plugins,
    ports,
    mode,
    clock,
  } = params;

  const spec = resolveBrandSpec(siteConfig);
  const format = sanitizeOgBookFormat(effectiveSearchParams?.get('format'));
  const rawVolume = sanitizeOgBookVolume(effectiveSearchParams?.get('volume'));

  const resolvedBook =
    prefetchedBook !== undefined
      ? prefetchedBook
      : mode === 'public'
        ? await resolvePluginOgContentForRoute({
            kind: 'books',
            slug: 'books',
            format,
            volume: rawVolume,
            canonicalUrl: `${origin}/books`,
            plugins,
            ports,
            siteConfig,
            mode,
            clock,
          })
        : null;

  const bookMeta = resolvedBook?.bookMetadata?.edition === 'public' ? resolvedBook.bookMetadata : null;

  const maxBound = bookMeta
    ? (bookMeta.selectedFormatTotalVolumes ??
      (format === 'epub' ? (bookMeta.epubTotalVolumes ?? bookMeta.totalVolumes) : bookMeta.totalVolumes))
    : undefined;
  const volume = sanitizeOgBookVolume(rawVolume, maxBound);
  const formatLabel = formatBookOgFormatLabel(format);

  let title = 'Family Book';
  let subtitle = 'Read or download archival family book editions';
  if (formatLabel && volume !== undefined) {
    title = `Family Book · Volume ${volume}`;
    subtitle = `${formatLabel} edition`;
  } else if (formatLabel) {
    title = `Family Book · ${formatLabel}`;
    subtitle = `Read or download the ${formatLabel} edition`;
  } else if (volume !== undefined) {
    title = `Family Book · Volume ${volume}`;
    subtitle = `Read or download Volume ${volume} of ${spec.title}`;
  }

  let metadataLine = spec.metadataLine;
  let vignetteDataUri: string | undefined;

  if (bookMeta) {
    const countParts: string[] = [];
    const displayVolumes =
      format === 'epub'
        ? (bookMeta.epubTotalVolumes ?? bookMeta.selectedFormatTotalVolumes ?? bookMeta.totalVolumes)
        : (bookMeta.selectedFormatTotalVolumes ?? bookMeta.totalVolumes);
    if (displayVolumes > 0) {
      countParts.push(`${displayVolumes} ${displayVolumes === 1 ? 'volume' : 'volumes'}`);
    }
    if (bookMeta.totalPeople > 0) {
      countParts.push(`${bookMeta.totalPeople} ${bookMeta.totalPeople === 1 ? 'ancestor' : 'ancestors'}`);
    }
    const pages = bookMeta.selectedVolumePageCount ?? bookMeta.pageCount;
    if (pages && pages > 0) {
      countParts.push(`${pages} pages`);
    }
    if (countParts.length > 0) {
      metadataLine = countParts.join(' · ');
    }
    if (!formatLabel && bookMeta.formats && bookMeta.formats.length > 0) {
      subtitle = bookMeta.formats.map((entry) => entry.label).join(' · ');
    }
    const coverCandidate = resolvedBook?.coverPreviewUrl ?? bookMeta.coverPreviewUrl;
    vignetteDataUri = await resolveBookCoverVignetteDataUri({
      coverPreviewUrl: coverCandidate,
      repository,
      mediaStore,
      assetHandler,
      origin,
    });
  }

  const baseCardOptions = {
    kicker: spec.title,
    title,
    subtitle,
    metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
    vignetteAlign: 'center' as const,
  };

  return {
    svg: renderOgCardSvg({
      ...baseCardOptions,
      ...(vignetteDataUri ? { vignetteDataUri } : {}),
    }),
    renderSvgWithoutVignette: vignetteDataUri ? () => renderOgCardSvg(baseCardOptions) : null,
  };
}

export async function resolveDynamicOgCardSvg(params: {
  parsed: ParsedDynamicOgPath;
  options: DynamicOgRequestOptions;
  mode: 'private' | 'public';
  origin: string;
  effectiveSearchParams?: URLSearchParams | undefined;
  prefetched: PrefetchedOgEntities;
}): Promise<ResolvedOgCardSvg> {
  const { parsed, options, mode, origin, effectiveSearchParams, prefetched } = params;
  const { siteConfig, repository, mediaStore, assetHandler, plugins, ports, clock } = options;
  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();

  switch (parsed.kind) {
    case 'site':
      return { svg: renderSiteCardSvg(siteConfig), renderSvgWithoutVignette: null };
    case 'tree':
      return {
        svg: await renderTreeOgCardSvg({ siteConfig, repository, effectiveSearchParams, refYear }),
        renderSvgWithoutVignette: null,
      };
    case 'map':
      return {
        svg: await renderMapOgCardSvg({ siteConfig, repository, effectiveSearchParams, refYear }),
        renderSvgWithoutVignette: null,
      };
    case 'kinship':
      return renderKinshipOgCardSvg({
        siteConfig,
        repository,
        mediaStore,
        effectiveSearchParams,
        refYear,
      });
    case 'time':
      return {
        svg: renderTimeOgCardSvg(siteConfig, effectiveSearchParams),
        renderSvgWithoutVignette: null,
      };
    case 'evidence':
      return renderEvidenceOgCardSvg({
        siteConfig,
        repository,
        mediaStore,
        assetHandler,
        origin,
        effectiveSearchParams,
        prefetchedReading: prefetched.readingDocument,
        refYear,
      });
    case 'places':
      return {
        svg: renderStaticSectionCardSvg(siteConfig, 'Places', 'Geographic gazetteer and historical places'),
        renderSvgWithoutVignette: null,
      };
    case 'stories':
      return {
        svg: renderStaticSectionCardSvg(
          siteConfig,
          'Family Stories',
          'Illustrated narratives and family stories'
        ),
        renderSvgWithoutVignette: null,
      };
    case 'story':
      return renderStoryOgCardSvg({
        slug: parsed.slug,
        prefetchedStory: prefetched.story,
        siteConfig,
        repository,
        mediaStore,
        assetHandler,
        origin,
        refYear,
      });
    case 'recipes':
      return { svg: renderGenericRecipesCardSvg(siteConfig), renderSvgWithoutVignette: null };
    case 'books':
      return renderBooksOgCardSvg({
        prefetchedBook: prefetched.book,
        effectiveSearchParams,
        siteConfig,
        repository,
        mediaStore,
        assetHandler,
        origin,
        plugins,
        ports,
        mode,
        clock,
      });
    case 'podcast':
      return {
        svg: renderStaticSectionCardSvg(
          siteConfig,
          'Family Podcast',
          'Narrated biographies and family stories'
        ),
        renderSvgWithoutVignette: null,
      };
    case 'recipe':
      return renderRecipeOgCardSvg({
        slug: parsed.slug,
        prefetchedRecipe: prefetched.recipe,
        siteConfig,
        repository,
        mediaStore,
        plugins,
        ports,
        mode,
        clock,
        refYear,
      });
    case 'place':
      return renderPlaceOgCardSvg({
        id: parsed.id,
        prefetchedPlace: prefetched.place,
        siteConfig,
        repository,
        mediaStore,
        refYear,
      });
    case 'person':
      return renderPersonOgCardSvg({
        id: parsed.id,
        prefetchedPerson: prefetched.person,
        siteConfig,
        repository,
        mediaStore,
        refYear,
      });
    case 'media':
      return renderMediaOgCardSvg({
        id: parsed.id,
        calloutParam: effectiveSearchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM),
        prefetchedMedia: prefetched.media,
        prefetchedVignetteCandidates: prefetched.mediaVignetteCandidates,
        siteConfig,
        repository,
        mediaStore,
        plugins,
        ports,
        mode,
        clock,
      });
  }
}
