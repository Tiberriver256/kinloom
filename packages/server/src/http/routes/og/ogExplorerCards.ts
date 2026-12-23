import {
  formatDeceasedLifespan,
  formatEvidenceTabLabel,
  isOgPersonRedacted,
  type KinloomSiteConfig,
  renderOgCardSvg,
  resolveAllowedOgBranch,
  resolveAllowedOgEra,
  resolveBrandSpec,
} from '@kinloom/core';
import {
  lookupOgPersonEntity,
  lookupOgPlaceEntity,
  type OgEntityStore,
  sanitizeOgEvidenceTab,
  sanitizeOgQueryValue,
  sanitizeOgYearValue,
} from '../../ogContentResolvers.js';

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
  effectiveSearchParams?: URLSearchParams | undefined;
  refYear?: number | undefined;
}): Promise<string> {
  const { siteConfig, repository, effectiveSearchParams, refYear } = params;
  const spec = resolveBrandSpec(siteConfig);
  const defaultMetaLine = spec.metadataLine;
  const focusParam = sanitizeOgQueryValue(effectiveSearchParams?.get('focus'));
  const allowedBranch = resolveAllowedOgBranch(effectiveSearchParams?.get('branch'), siteConfig);
  const focusPerson = focusParam ? await lookupOgPersonEntity(repository, focusParam) : null;
  const focusRedacted = Boolean(focusPerson && isOgPersonRedacted(focusPerson, siteConfig.privacy, refYear));
  if (focusPerson && !focusRedacted) {
    const displayName = focusPerson.full_name.trim() || 'Historical Person';
    const lifespan = formatDeceasedLifespan(focusPerson);
    const subtitle = allowedBranch
      ? `${lifespan} · ${allowedBranch.label} branch`
      : `${lifespan} · Interactive family pedigree`;
    return renderOgCardSvg({
      kicker: `${spec.title} · Family Tree`,
      title: displayName,
      subtitle,
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  if (allowedBranch && !focusRedacted) {
    return renderOgCardSvg({
      kicker: spec.title,
      title: formatOgBranchCardTitle(allowedBranch.label),
      subtitle: 'Interactive pedigree and lineage explorer',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  return renderOgCardSvg({
    kicker: spec.title,
    title: 'Family Tree',
    subtitle: 'Interactive pedigree and lineage explorer',
    metadataLine: defaultMetaLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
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
  effectiveSearchParams?: URLSearchParams | undefined;
  refYear?: number | undefined;
}): Promise<string> {
  const { siteConfig, repository, effectiveSearchParams, refYear } = params;
  const spec = resolveBrandSpec(siteConfig);
  const defaultMetaLine = spec.metadataLine;
  const fromParam = sanitizeOgQueryValue(effectiveSearchParams?.get('from'));
  const toParam = sanitizeOgQueryValue(effectiveSearchParams?.get('to'));
  const [fromPerson, toPerson] = await Promise.all([
    fromParam ? lookupOgPersonEntity(repository, fromParam) : Promise.resolve(null),
    toParam ? lookupOgPersonEntity(repository, toParam) : Promise.resolve(null),
  ]);
  const anyRedacted = Boolean(
    (fromPerson && isOgPersonRedacted(fromPerson, siteConfig.privacy, refYear)) ||
      (toPerson && isOgPersonRedacted(toPerson, siteConfig.privacy, refYear))
  );
  if (!anyRedacted && fromPerson && toPerson) {
    const fromName = fromPerson.full_name.trim() || 'Historical Person';
    const toName = toPerson.full_name.trim() || 'Historical Person';
    return renderOgCardSvg({
      kicker: `${spec.title} · Kinship Finder`,
      title: `${fromName} & ${toName}`,
      subtitle: 'Shared ancestry and family relationship path',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  }
  return renderOgCardSvg({
    kicker: spec.title,
    title: 'Kinship Finder',
    subtitle: 'Explore family relationships and shared ancestry',
    metadataLine: defaultMetaLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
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

export function renderEvidenceOgCardSvg(
  siteConfig: KinloomSiteConfig,
  effectiveSearchParams?: URLSearchParams
): string {
  const spec = resolveBrandSpec(siteConfig);
  const tabParam = sanitizeOgEvidenceTab(effectiveSearchParams?.get('tab'));
  const tabLabel = formatEvidenceTabLabel(tabParam);
  return renderOgCardSvg({
    kicker: spec.title,
    title: tabLabel ? `Evidence Registry · ${tabLabel}` : 'Evidence Registry',
    subtitle: tabLabel
      ? `${tabLabel} in the archival evidence registry`
      : 'Original sources, preserved discrepancies, and archival scans',
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}
