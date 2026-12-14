import { escapeXml } from './brandkitSvg.js';
import { edtfYear } from './edtf.js';
import { fastLocaleCompare } from './fastCompare.js';
import { isPersonLivingPublic } from './privacy.js';
import { normalizePwaBaseUrl } from './pwa.js';
import type { KinloomSiteConfig, PrivacyConfig } from './schemas/config.js';
import type { Place, RawPerson } from './schemas/entities.js';

export const DEFAULT_PUBLIC_SITEMAP_ROUTES: readonly string[] = [
  '/',
  '/places',
  '/tree',
  '/map',
  '/kinship',
  '/time',
  '/evidence',
];

export type SeoRouteDescriptor =
  | { readonly kind: 'site' }
  | { readonly kind: 'person'; readonly id?: string | undefined }
  | { readonly kind: 'place'; readonly id?: string | undefined }
  | { readonly kind: 'tree' }
  | { readonly kind: 'map' }
  | { readonly kind: 'kinship' };

export interface BuildSitemapXmlOptions {
  readonly siteConfig?: KinloomSiteConfig | null | undefined;
  readonly canonicalOrigin: string;
  readonly publicRoutes?: readonly string[] | undefined;
  readonly people?: readonly RawPerson[] | undefined;
  readonly places?: readonly Place[] | undefined;
  readonly privacyConfig?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear?: number | undefined;
  readonly lastmod?: string | undefined;
}

export interface BuildWebSiteJsonLdOptions {
  readonly siteConfig?: KinloomSiteConfig | null | undefined;
  readonly canonicalUrl: string;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly imageUrl?: string | undefined;
}

export interface BuildPersonJsonLdOptions {
  readonly person: RawPerson;
  readonly canonicalUrl: string;
  readonly siteConfig?: KinloomSiteConfig | null | undefined;
  readonly privacyConfig?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear?: number | undefined;
  readonly imageUrl?: string | undefined;
}

export interface BuildPlaceJsonLdOptions {
  readonly place: Place;
  readonly canonicalUrl: string;
  readonly imageUrl?: string | undefined;
}

export interface BuildRouteJsonLdOptions {
  readonly siteConfig?: KinloomSiteConfig | null | undefined;
  readonly route: SeoRouteDescriptor;
  readonly canonicalUrl: string;
  readonly person?: RawPerson | null | undefined;
  readonly place?: Place | null | undefined;
  readonly privacyConfig?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear?: number | undefined;
  readonly imageUrl?: string | undefined;
}

const ISO_DATE_PATTERN = /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/;

/**
 * Validates and normalizes an absolute `http://` or `https://` base URL, stripping
 * trailing slashes while preserving any configured subpath prefix (for example,
 * `https://tiberriver256.github.io/kinloom`).
 */
export function normalizeSeoBaseUrl(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
      return null;
    }
    const basePath = normalizePwaBaseUrl(parsed.pathname);
    return basePath === '/' ? parsed.origin : `${parsed.origin}${basePath.slice(0, -1)}`;
  } catch {
    return null;
  }
}

/**
 * Resolves the canonical base origin/URL for SEO outputs from an optional configured
 * `site.canonicalUrl` and an optional request fallback origin.
 */
export function resolveSeoCanonicalOrigin(
  canonicalUrl?: string | null,
  fallbackOrigin?: string | null
): string | null {
  return normalizeSeoBaseUrl(canonicalUrl) ?? normalizeSeoBaseUrl(fallbackOrigin);
}

/**
 * Joins a validated `http(s)://` canonical base URL with a route path.
 */
export function buildCanonicalRouteUrl(canonicalOrigin: string, routePath: string): string {
  const normalizedBase = normalizeSeoBaseUrl(canonicalOrigin);
  if (!normalizedBase) {
    throw new RangeError(
      `Invalid canonical origin '${canonicalOrigin}'. Expected an http:// or https:// URL.`
    );
  }
  const trimmed = routePath.trim();
  if (!trimmed || trimmed === '/') {
    return `${normalizedBase}/`;
  }
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${normalizedBase}${normalizedPath}`;
}

/**
 * Evaluates whether a person record is deceased and safe to expose in public SEO
 * outputs (`/sitemap.xml` and Schema.org `Person` JSON-LD).
 *
 * @remarks
 * Fail-closed: delegates to {@link isPersonLivingPublic} with `referenceYear ?? 0`,
 * treating explicitly living people, undated people without a death record, and people
 * within the living cutoff window as living (non-indexable).
 */
export function isPersonPubliclyIndexable(
  person: Pick<RawPerson, 'is_living' | 'birth_edtf' | 'death_edtf'>,
  privacy?: Partial<PrivacyConfig> | null,
  referenceYear?: number
): boolean {
  const effectiveReferenceYear = referenceYear ?? privacy?.referenceYear ?? 0;
  return !isPersonLivingPublic({
    explicitLiving: person.is_living,
    hasDeathOrBurial: Boolean(person.death_edtf?.trim()),
    birthYear: edtfYear(person.birth_edtf),
    earliestEventYear: null,
    referenceYear: effectiveReferenceYear,
    livingCutoffYears: privacy?.livingCutoffYears,
  });
}

function toSchemaIsoDate(edtf: string | null | undefined): string | null {
  const trimmed = edtf?.trim();
  if (!trimmed) {
    return null;
  }
  if (ISO_DATE_PATTERN.test(trimmed)) {
    return trimmed;
  }
  const year = edtfYear(trimmed);
  return year !== null ? String(year) : null;
}

/**
 * Builds a deterministic UTF-8 XML sitemap (`urlset`) listing public index routes,
 * deceased people (filtered through {@link isPersonPubliclyIndexable}), and places.
 *
 * @remarks
 * Living-person privacy filter: raw or pre-filtered `people` arrays are always
 * re-filtered fail-closed via `isPersonLivingPublic` (`referenceYear ?? 0`) so living
 * and undated people without a death record never appear in sitemap URLs.
 */
export function buildSitemapXml(options: BuildSitemapXmlOptions): string {
  const normalizedOrigin = normalizeSeoBaseUrl(options.canonicalOrigin);
  if (!normalizedOrigin) {
    throw new RangeError(
      `Invalid canonicalOrigin '${options.canonicalOrigin}'. Expected an http:// or https:// URL.`
    );
  }

  const privacy = options.privacyConfig ?? options.siteConfig?.privacy;
  const referenceYear = options.referenceYear ?? privacy?.referenceYear;
  const routes = options.publicRoutes ?? DEFAULT_PUBLIC_SITEMAP_ROUTES;
  const lastmod = options.lastmod?.trim() || null;

  const seenUrls = new Set<string>();
  const urls: string[] = [];

  const pushUrl = (routePath: string): void => {
    const loc = buildCanonicalRouteUrl(normalizedOrigin, routePath);
    if (!seenUrls.has(loc)) {
      seenUrls.add(loc);
      urls.push(loc);
    }
  };

  for (const route of routes) {
    if (route.trim().length > 0) {
      pushUrl(route);
    }
  }

  if (options.people && options.people.length > 0) {
    const indexablePeople = options.people
      .filter(
        (person) => person.id.trim().length > 0 && isPersonPubliclyIndexable(person, privacy, referenceYear)
      )
      .sort((a, b) => fastLocaleCompare(a.id, b.id));
    for (const person of indexablePeople) {
      pushUrl(`/person/${encodeURIComponent(person.id)}`);
    }
  }

  if (options.places && options.places.length > 0) {
    const indexablePlaces = options.places
      .filter((place) => place.id.trim().length > 0)
      .sort((a, b) => fastLocaleCompare(a.id, b.id));
    for (const place of indexablePlaces) {
      pushUrl(`/place/${encodeURIComponent(place.id)}`);
    }
  }

  const lastmodTag = lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : '';
  const urlLines = urls.map((loc) => `  <url><loc>${escapeXml(loc)}</loc>${lastmodTag}</url>`);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urlLines,
    '</urlset>',
    '',
  ].join('\n');
}

/**
 * Serializes a JSON-LD object safely for embedding inside `<script type="application/ld+json">`.
 * Escapes `<`, `>`, `&`, U+2028, and U+2029 as Unicode escapes so user-authored text
 * containing `</script>` or `<!--` can never terminate the script element while parsing
 * back identically via `JSON.parse`.
 */
export function serializeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Renders an HTML `<script type="application/ld+json">` tag with XSS-safe JSON-LD content.
 */
export function renderJsonLdScriptTag(data: Record<string, unknown>): string {
  return `<script type="application/ld+json">${serializeJsonLd(data)}</script>`;
}

/**
 * Renders an XML-escaped `<link rel="canonical" href="..." />` tag after validating
 * that `canonicalUrl` uses an `http://` or `https://` scheme.
 */
export function renderCanonicalLinkTag(canonicalUrl: string): string {
  const trimmed = canonicalUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new RangeError(`Invalid canonicalUrl '${canonicalUrl}'. Expected an http:// or https:// URL.`);
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
    throw new RangeError(`Invalid canonicalUrl '${canonicalUrl}'. Expected an http:// or https:// URL.`);
  }
  return `<link rel="canonical" href="${escapeXml(trimmed)}" />`;
}

/**
 * Builds a Schema.org `WebSite` JSON-LD object for an archive home or directory route.
 */
export function buildWebSiteJsonLd(options: BuildWebSiteJsonLdOptions): Record<string, unknown> {
  const name =
    options.name?.trim() ||
    options.siteConfig?.brand?.title?.trim() ||
    options.siteConfig?.site.title.trim() ||
    'Kinloom';
  const description = options.description?.trim() || options.siteConfig?.site.description?.trim() || '';
  const imageUrl = options.imageUrl?.trim() || '';

  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name,
    url: options.canonicalUrl,
    ...(description ? { description } : {}),
    ...(imageUrl ? { image: imageUrl } : {}),
  };
}

/**
 * Builds a Schema.org `Person` JSON-LD object for a deceased person, or returns `null`
 * if the person is living or undated without a death record.
 *
 * @remarks
 * Living-person privacy filter: fail-closed via {@link isPersonPubliclyIndexable}.
 */
export function buildPersonJsonLd(options: BuildPersonJsonLdOptions): Record<string, unknown> | null {
  const privacy = options.privacyConfig ?? options.siteConfig?.privacy;
  const referenceYear = options.referenceYear ?? privacy?.referenceYear;
  if (!isPersonPubliclyIndexable(options.person, privacy, referenceYear)) {
    return null;
  }

  const displayName = options.person.full_name.trim() || 'Historical Person';
  const givenName = options.person.given_name.trim();
  const familyName = options.person.surname.trim();
  const alternateNames = options.person.alt_names.map((n) => n.trim()).filter((n) => n.length > 0);
  const birthDate = toSchemaIsoDate(options.person.birth_edtf);
  const deathDate = toSchemaIsoDate(options.person.death_edtf);
  const imageUrl = options.imageUrl?.trim() || '';

  return {
    '@context': 'https://schema.org',
    '@type': 'Person',
    name: displayName,
    url: options.canonicalUrl,
    ...(givenName ? { givenName } : {}),
    ...(familyName ? { familyName } : {}),
    ...(alternateNames.length > 0 ? { alternateName: alternateNames } : {}),
    ...(birthDate ? { birthDate } : {}),
    ...(deathDate ? { deathDate } : {}),
    ...(imageUrl ? { image: imageUrl } : {}),
  };
}

/**
 * Builds a Schema.org `Place` JSON-LD object for an archival place route.
 */
export function buildPlaceJsonLd(options: BuildPlaceJsonLdOptions): Record<string, unknown> {
  const placeName = options.place.full_name.trim() || options.place.name.trim() || 'Historical Place';
  const description = options.place.summary?.trim() || '';
  const imageUrl = options.imageUrl?.trim() || '';
  const hasCoords = Number.isFinite(options.place.lat) && Number.isFinite(options.place.lng);

  return {
    '@context': 'https://schema.org',
    '@type': 'Place',
    name: placeName,
    url: options.canonicalUrl,
    ...(description ? { description } : {}),
    ...(hasCoords
      ? {
          geo: {
            '@type': 'GeoCoordinates',
            latitude: options.place.lat,
            longitude: options.place.lng,
          },
        }
      : {}),
    ...(imageUrl ? { image: imageUrl } : {}),
  };
}

/**
 * Builds route-appropriate Schema.org JSON-LD for public HTML routes (`/`, `/tree`,
 * `/map`, `/kinship`, deceased `/person/:id`, and `/place/:id`).
 *
 * @remarks
 * Living-person privacy filter: living or undated people without a death record never
 * produce `Person` JSON-LD and fall back to generic `WebSite` JSON-LD.
 */
export function buildRouteJsonLd(options: BuildRouteJsonLdOptions): Record<string, unknown> {
  if (options.route.kind === 'person' && options.person) {
    const personJsonLd = buildPersonJsonLd({
      person: options.person,
      canonicalUrl: options.canonicalUrl,
      siteConfig: options.siteConfig,
      privacyConfig: options.privacyConfig,
      referenceYear: options.referenceYear,
      imageUrl: options.imageUrl,
    });
    if (personJsonLd) {
      return personJsonLd;
    }
  }

  if (options.route.kind === 'place' && options.place) {
    return buildPlaceJsonLd({
      place: options.place,
      canonicalUrl: options.canonicalUrl,
      imageUrl: options.imageUrl,
    });
  }

  return buildWebSiteJsonLd({
    siteConfig: options.siteConfig,
    canonicalUrl: options.canonicalUrl,
    imageUrl: options.imageUrl,
  });
}
