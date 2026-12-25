import {
  type AssetHandler,
  extractPersonMonogramInitials,
  formatDeceasedLifespan,
  formatEvidenceTabLabel,
  isOgPersonRedacted,
  type KinloomSiteConfig,
  type MediaStore,
  type OgKinshipMetadataInput,
  type OgKinshipPortraitSlot,
  type OgReadingDocumentMetadataInput,
  type RawPerson,
  renderOgCardSvg,
  resolveAllowedOgBranch,
  resolveAllowedOgEra,
  resolveBrandSpec,
} from '@kinloom/core';
import {
  lookupOgPersonEntity,
  lookupOgPlaceEntity,
  type OgEntityStore,
  resolveSafeReadingDocumentForOg,
  sanitizeOgEvidenceTab,
  sanitizeOgQueryValue,
  sanitizeOgReadingPage,
  sanitizeOgReadingSourceId,
  sanitizeOgTreeSurface,
  sanitizeOgYearValue,
} from '../../ogContentResolvers.js';
import { resolveKinshipOgSummary } from '../../ogKinshipResolver.js';
import type { ResolvedOgCardSvg } from './ogPathAndCache.js';
import {
  resolvePersonPortraitVignetteDataUri,
  resolveReadingScanVignetteDataUri,
} from './ogVignettePrivacy.js';

export function renderSiteCardSvg(siteConfig: KinloomSiteConfig): string {
  const spec = resolveBrandSpec(siteConfig);
  return renderOgCardSvg({
    title: spec.title,
    subtitle: spec.subtitle,
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

export function renderGenericRecipesCardSvg(siteConfig: KinloomSiteConfig): string {
  const spec = resolveBrandSpec(siteConfig);
  return renderOgCardSvg({
    kicker: spec.title,
    title: 'Family Recipes',
    subtitle: 'Heirloom family recipes and kitchen stories',
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

export function renderStaticSectionCardSvg(
  siteConfig: KinloomSiteConfig,
  title: string,
  subtitle: string
): string {
  const spec = resolveBrandSpec(siteConfig);
  return renderOgCardSvg({
    kicker: spec.title,
    title,
    subtitle,
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

function formatOgBranchCardTitle(label: string): string {
  return /\bbranch$/i.test(label) ? label : `${label} Branch`;
}

export async function renderTreeOgCardSvg(params: {
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  effectiveSearchParams?: URLSearchParams | undefined;
  prefetchedFocusPerson?: RawPerson | null | undefined;
  prefetchedAnchorPerson?: RawPerson | null | undefined;
  refYear?: number | undefined;
}): Promise<ResolvedOgCardSvg> {
  const {
    siteConfig,
    repository,
    mediaStore,
    effectiveSearchParams,
    prefetchedFocusPerson,
    prefetchedAnchorPerson,
    refYear,
  } = params;
  const spec = resolveBrandSpec(siteConfig);
  const defaultMetaLine = spec.metadataLine;
  const surface = sanitizeOgTreeSurface(
    effectiveSearchParams?.get('surface'),
    effectiveSearchParams?.get('view')
  );
  const anchorParam = sanitizeOgQueryValue(effectiveSearchParams?.get('anchor'));
  const focusParam = sanitizeOgQueryValue(effectiveSearchParams?.get('focus'));
  const allowedBranch = resolveAllowedOgBranch(effectiveSearchParams?.get('branch'), siteConfig);
  const [focusPerson, anchorPerson] = await Promise.all([
    prefetchedFocusPerson !== undefined
      ? Promise.resolve(prefetchedFocusPerson)
      : focusParam
        ? lookupOgPersonEntity(repository, focusParam)
        : Promise.resolve(null),
    prefetchedAnchorPerson !== undefined
      ? Promise.resolve(prefetchedAnchorPerson)
      : anchorParam
        ? lookupOgPersonEntity(repository, anchorParam)
        : Promise.resolve(null),
  ]);
  const focusRedacted = Boolean(focusPerson && isOgPersonRedacted(focusPerson, siteConfig.privacy, refYear));
  const anchorRedacted = Boolean(
    anchorPerson && isOgPersonRedacted(anchorPerson, siteConfig.privacy, refYear)
  );
  const anyRedacted = focusRedacted || anchorRedacted;

  if (surface === 'fan') {
    const fanPerson = !anyRedacted ? (anchorPerson ?? focusPerson) : null;
    if (fanPerson) {
      const displayName = fanPerson.full_name.trim() || 'Historical Person';
      const lifespan = formatDeceasedLifespan(fanPerson);
      const subtitle = allowedBranch
        ? `${lifespan} · ${allowedBranch.label} branch`
        : `${lifespan} · Ancestor Fan Chart`;
      const portraitDataUri = await resolvePersonPortraitVignetteDataUri(fanPerson, repository, mediaStore);
      const initials = extractPersonMonogramInitials(displayName);
      const baseCardOptions = {
        kicker: `${spec.title} · Ancestor Fan Chart`,
        title: displayName,
        subtitle,
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      };
      return {
        svg: renderOgCardSvg({
          ...baseCardOptions,
          fanChart: {
            initials,
            ...(portraitDataUri ? { portraitDataUri } : {}),
          },
        }),
        renderSvgWithoutVignette: portraitDataUri
          ? () =>
              renderOgCardSvg({
                ...baseCardOptions,
                fanChart: { initials },
              })
          : null,
      };
    }

    if (allowedBranch && !anyRedacted) {
      return {
        svg: renderOgCardSvg({
          kicker: `${spec.title} · Ancestor Fan Chart`,
          title: formatOgBranchCardTitle(allowedBranch.label),
          subtitle: 'Concentric ancestral lineage and family pedigree',
          metadataLine: defaultMetaLine,
          footerCredit: spec.footerCredit,
          surface: spec.surface,
          accent: spec.accent,
          fanChart: {},
        }),
        renderSvgWithoutVignette: null,
      };
    }

    return {
      svg: renderOgCardSvg({
        kicker: spec.title,
        title: 'Ancestor Fan Chart',
        subtitle: 'Concentric ancestral lineage and family pedigree',
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
        fanChart: {},
      }),
      renderSvgWithoutVignette: null,
    };
  }

  if (focusPerson && !anyRedacted) {
    const displayName = focusPerson.full_name.trim() || 'Historical Person';
    const lifespan = formatDeceasedLifespan(focusPerson);
    const subtitle = allowedBranch
      ? `${lifespan} · ${allowedBranch.label} branch`
      : `${lifespan} · Interactive family pedigree`;
    return {
      svg: renderOgCardSvg({
        kicker: `${spec.title} · Family Tree`,
        title: displayName,
        subtitle,
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      }),
      renderSvgWithoutVignette: null,
    };
  }
  if (allowedBranch && !anyRedacted) {
    return {
      svg: renderOgCardSvg({
        kicker: spec.title,
        title: formatOgBranchCardTitle(allowedBranch.label),
        subtitle: 'Interactive pedigree and lineage explorer',
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      }),
      renderSvgWithoutVignette: null,
    };
  }
  return {
    svg: renderOgCardSvg({
      kicker: spec.title,
      title: 'Family Tree',
      subtitle: 'Interactive pedigree and lineage explorer',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    }),
    renderSvgWithoutVignette: null,
  };
}

export async function renderMapOgCardSvg(params: {
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  effectiveSearchParams?: URLSearchParams | undefined;
  refYear?: number | undefined;
}): Promise<string> {
  const { siteConfig, repository, effectiveSearchParams, refYear } = params;
  const spec = resolveBrandSpec(siteConfig);
  const defaultMetaLine = spec.metadataLine;
  const personParam = sanitizeOgQueryValue(effectiveSearchParams?.get('person'));
  const placeParam = sanitizeOgQueryValue(effectiveSearchParams?.get('place'));
  const allowedEra = resolveAllowedOgEra(effectiveSearchParams?.get('era'), siteConfig);
  const yearParam = sanitizeOgYearValue(effectiveSearchParams?.get('year'));
  const [mapPerson, mapPlace] = await Promise.all([
    personParam ? lookupOgPersonEntity(repository, personParam) : Promise.resolve(null),
    placeParam ? lookupOgPlaceEntity(repository, placeParam) : Promise.resolve(null),
  ]);
  const personRedacted = Boolean(mapPerson && isOgPersonRedacted(mapPerson, siteConfig.privacy, refYear));
  if (personRedacted) {
    return renderOgCardSvg({
      kicker: spec.title,
      title: 'Migration Map',
      subtitle: 'Geographic places and family journeys',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  if (mapPerson) {
    const displayName = mapPerson.full_name.trim() || 'Historical Person';
    const detailParts = [yearParam, allowedEra?.label].filter(Boolean).join(' · ');
    return renderOgCardSvg({
      kicker: `${spec.title} · Migration Map`,
      title: displayName,
      subtitle: detailParts
        ? `Geographic journey · ${detailParts}`
        : 'Geographic places and recorded journeys',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  if (mapPlace) {
    const placeName = mapPlace.full_name.trim() || mapPlace.name.trim() || 'Historical Place';
    return renderOgCardSvg({
      kicker: `${spec.title} · Migration Map`,
      title: placeName,
      subtitle: mapPlace.summary?.trim() || 'Geographic places and surrounding settlements',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  if (yearParam || allowedEra) {
    const filterLabel = [yearParam, allowedEra?.label].filter(Boolean).join(' · ');
    return renderOgCardSvg({
      kicker: spec.title,
      title: `Migration Map · ${filterLabel}`,
      subtitle: 'Geographic places and family journeys',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  return renderOgCardSvg({
    kicker: spec.title,
    title: 'Migration Map',
    subtitle: 'Geographic places and family journeys',
    metadataLine: defaultMetaLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

export async function renderKinshipOgCardSvg(params: {
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  effectiveSearchParams?: URLSearchParams | undefined;
  prefetchedFromPerson?: RawPerson | null | undefined;
  prefetchedToPerson?: RawPerson | null | undefined;
  prefetchedKinship?: OgKinshipMetadataInput | null | undefined;
  refYear?: number | undefined;
}): Promise<ResolvedOgCardSvg> {
  const {
    siteConfig,
    repository,
    mediaStore,
    effectiveSearchParams,
    prefetchedFromPerson,
    prefetchedToPerson,
    prefetchedKinship,
    refYear,
  } = params;
  const spec = resolveBrandSpec(siteConfig);
  const defaultMetaLine = spec.metadataLine;
  const fromParam = sanitizeOgQueryValue(effectiveSearchParams?.get('from'));
  const toParam = sanitizeOgQueryValue(effectiveSearchParams?.get('to'));
  const [fromPerson, toPerson] = await Promise.all([
    prefetchedFromPerson !== undefined
      ? Promise.resolve(prefetchedFromPerson)
      : fromParam
        ? lookupOgPersonEntity(repository, fromParam)
        : Promise.resolve(null),
    prefetchedToPerson !== undefined
      ? Promise.resolve(prefetchedToPerson)
      : toParam
        ? lookupOgPersonEntity(repository, toParam)
        : Promise.resolve(null),
  ]);
  const anyRedacted = Boolean(
    (fromPerson && isOgPersonRedacted(fromPerson, siteConfig.privacy, refYear)) ||
      (toPerson && isOgPersonRedacted(toPerson, siteConfig.privacy, refYear))
  );
  if (!anyRedacted && fromPerson && toPerson) {
    const fromName = fromPerson.full_name.trim() || 'Historical Person';
    const toName = toPerson.full_name.trim() || 'Historical Person';
    const [kinship, fromPortraitUri, toPortraitUri] = await Promise.all([
      prefetchedKinship !== undefined
        ? Promise.resolve(prefetchedKinship)
        : resolveKinshipOgSummary({
            fromPerson,
            toPerson,
            entityStore: repository,
            siteConfig,
            refYear,
          }),
      resolvePersonPortraitVignetteDataUri(fromPerson, repository, mediaStore),
      resolvePersonPortraitVignetteDataUri(toPerson, repository, mediaStore),
    ]);

    const title = kinship?.connected && kinship.headline ? kinship.headline : `${fromName} & ${toName}`;

    let subtitle = 'Shared ancestry and family relationship path';
    if (kinship?.connected) {
      const stepsLabel = `${kinship.stepCount} step${kinship.stepCount === 1 ? '' : 's'}`;
      const ancestorName = kinship.commonAncestorName?.trim();
      if (ancestorName) {
        subtitle =
          kinship.connectorKind === 'mrca'
            ? `Common ancestor: ${ancestorName} · ${stepsLabel}`
            : `Connected via ${ancestorName} · ${stepsLabel}`;
      } else {
        subtitle = `${stepsLabel} · Traced through documented family links`;
      }
    } else if (kinship && !kinship.connected) {
      subtitle = 'No documented kinship path in this archive';
    }

    let metadataLine = defaultMetaLine;
    if (kinship?.overlapYears) {
      const { start, end, durationYears } = kinship.overlapYears;
      metadataLine = `${durationYears} yr${durationYears === 1 ? '' : 's'} overlap · ${start}–${end}`;
    } else if (kinship) {
      metadataLine = kinship.lifespanSpan
        ? `No lifespan overlap · ${kinship.lifespanSpan}`
        : 'No lifespan overlap';
    }

    const monogramSlots: readonly [OgKinshipPortraitSlot, OgKinshipPortraitSlot] = [
      { initials: extractPersonMonogramInitials(fromName) },
      { initials: extractPersonMonogramInitials(toName) },
    ];
    const portraitSlots: readonly [OgKinshipPortraitSlot, OgKinshipPortraitSlot] = [
      {
        initials: monogramSlots[0].initials,
        ...(fromPortraitUri ? { portraitDataUri: fromPortraitUri } : {}),
      },
      {
        initials: monogramSlots[1].initials,
        ...(toPortraitUri ? { portraitDataUri: toPortraitUri } : {}),
      },
    ];

    const baseCardOptions = {
      kicker: `${spec.title} · Kinship Finder`,
      title,
      subtitle,
      metadataLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    };

    const hasAnyPortrait = Boolean(fromPortraitUri || toPortraitUri);
    return {
      svg: renderOgCardSvg({
        ...baseCardOptions,
        kinshipPortraits: portraitSlots,
      }),
      renderSvgWithoutVignette: hasAnyPortrait
        ? () =>
            renderOgCardSvg({
              ...baseCardOptions,
              kinshipPortraits: monogramSlots,
            })
        : null,
    };
  }
  return {
    svg: renderOgCardSvg({
      kicker: spec.title,
      title: 'Kinship Finder',
      subtitle: 'Explore family relationships and shared ancestry',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    }),
    renderSvgWithoutVignette: null,
  };
}

export function renderTimeOgCardSvg(
  siteConfig: KinloomSiteConfig,
  effectiveSearchParams?: URLSearchParams
): string {
  const spec = resolveBrandSpec(siteConfig);
  const yearParam = sanitizeOgYearValue(effectiveSearchParams?.get('year'));
  const allowedEra = resolveAllowedOgEra(effectiveSearchParams?.get('era'), siteConfig);
  const title = yearParam
    ? `Historical Snapshot ${yearParam}`
    : allowedEra
      ? `Historical Snapshot · ${allowedEra.label}`
      : 'Historical Snapshot';
  const subtitle = yearParam
    ? `Family archive snapshot for the year ${yearParam}`
    : allowedEra
      ? `Family archive snapshot for ${allowedEra.label}`
      : 'Explore family history across time';
  return renderOgCardSvg({
    kicker: spec.title,
    title,
    subtitle,
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

export async function renderEvidenceOgCardSvg(params: {
  siteConfig: KinloomSiteConfig;
  repository: OgEntityStore;
  mediaStore?: MediaStore | undefined;
  assetHandler?: AssetHandler | undefined;
  origin: string;
  effectiveSearchParams?: URLSearchParams | undefined;
  prefetchedReading?: OgReadingDocumentMetadataInput | null | undefined;
  refYear?: number | undefined;
}): Promise<ResolvedOgCardSvg> {
  const {
    siteConfig,
    repository,
    mediaStore,
    assetHandler,
    origin,
    effectiveSearchParams,
    prefetchedReading,
    refYear,
  } = params;
  const spec = resolveBrandSpec(siteConfig);
  const readId = sanitizeOgReadingSourceId(effectiveSearchParams?.get('read'));
  const readPage = readId ? sanitizeOgReadingPage(effectiveSearchParams?.get('page')) : undefined;

  let readingDoc: OgReadingDocumentMetadataInput | null =
    prefetchedReading !== undefined ? prefetchedReading : null;

  if (prefetchedReading === undefined && readId) {
    const resolved = await resolveSafeReadingDocumentForOg({
      sourceId: readId,
      page: readPage,
      assetHandler,
      origin,
      entityStore: repository,
      siteConfig,
      referenceYear: refYear,
    });
    readingDoc = resolved.status === 'ok' ? resolved.document : null;
  }

  if (readingDoc) {
    const docTitle = readingDoc.title.trim() || 'Original Source';
    const subtitle =
      readingDoc.excerpt?.trim() ||
      readingDoc.provenance?.trim() ||
      'Archival manuscript and verified transcript';
    const pageCountBadge =
      readingDoc.totalPages && readingDoc.totalPages > 0
        ? `${readingDoc.totalPages} ${readingDoc.totalPages === 1 ? 'page' : 'pages'}`
        : null;
    const metadataLine =
      [readingDoc.pageLabel?.trim() || null, readingDoc.author?.trim() || null, pageCountBadge]
        .filter(Boolean)
        .join(' · ') || spec.metadataLine;
    const vignetteDataUri = await resolveReadingScanVignetteDataUri({
      imageUrl: readingDoc.imageUrl,
      repository,
      mediaStore,
      assetHandler,
      origin,
    });
    const baseCardOptions = {
      kicker: spec.title,
      title: docTitle,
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

  const tabParam = sanitizeOgEvidenceTab(effectiveSearchParams?.get('tab'));
  const tabLabel = formatEvidenceTabLabel(tabParam);
  return {
    svg: renderOgCardSvg({
      kicker: spec.title,
      title: tabLabel ? `Evidence Registry · ${tabLabel}` : 'Evidence Registry',
      subtitle: tabLabel
        ? `${tabLabel} in the archival evidence registry`
        : 'Original sources, preserved discrepancies, and archival scans',
      metadataLine: spec.metadataLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    }),
    renderSvgWithoutVignette: null,
  };
}
