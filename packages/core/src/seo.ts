import { escapeXml } from './brandkitSvg.js';
import { edtfYear } from './edtf.js';
import { fastLocaleCompare } from './fastCompare.js';
import {
  collectLivingNames,
  compileLivingNamePattern,
  isLivingOnlyNarrative,
  isPersonLivingPublic,
  scrubLivingNames,
} from './privacy.js';
import { normalizePwaBaseUrl } from './pwa.js';
import type { KinloomSiteConfig, PrivacyConfig } from './schemas/config.js';
import type { Narrative, Place, RawEvent, RawPerson } from './schemas/entities.js';

export const DEFAULT_PUBLIC_SITEMAP_ROUTES: readonly string[] = [
  '/',
  '/places',
  '/tree',
  '/map',
  '/kinship',
  '/time',
  '/evidence',
];

const BOOK_PUBLISHING_PLUGIN_ID = 'kinloom-book-publishing';

export type SeoRouteDescriptor =
  | { readonly kind: 'site' }
  | { readonly kind: 'person'; readonly id?: string | undefined }
  | { readonly kind: 'place'; readonly id?: string | undefined }
  | { readonly kind: 'places' }
  | {
      readonly kind: 'tree';
      readonly surface?: 'fan' | undefined;
      readonly anchor?: string | undefined;
      readonly focus?: string | undefined;
      readonly branch?: string | undefined;
    }
  | {
      readonly kind: 'map';
      readonly person?: string | undefined;
      readonly place?: string | undefined;
      readonly era?: string | undefined;
      readonly year?: string | undefined;
    }
  | { readonly kind: 'kinship'; readonly from?: string | undefined; readonly to?: string | undefined }
  | { readonly kind: 'stories' }
  | { readonly kind: 'story'; readonly slug?: string | undefined }
  | { readonly kind: 'recipes' }
  | { readonly kind: 'recipe'; readonly slug?: string | undefined }
  | { readonly kind: 'time'; readonly year?: string | undefined; readonly era?: string | undefined }
  | {
      readonly kind: 'evidence';
      readonly tab?: string | undefined;
      readonly read?: string | undefined;
      readonly page?: number | undefined;
    }
  | {
      readonly kind: 'books';
      readonly format?: 'portrait-pdf' | 'landscape-pdf' | 'epub' | undefined;
      readonly volume?: number | undefined;
    }
  | { readonly kind: 'media'; readonly id?: string | undefined; readonly callout?: string | undefined }
  | { readonly kind: 'podcast' };

export interface BuildSitemapXmlOptions {
  readonly siteConfig?: KinloomSiteConfig | null | undefined;
  readonly canonicalOrigin: string;
  readonly publicRoutes?: readonly string[] | undefined;
  readonly includeBooksRoute?: boolean | undefined;
  readonly includePodcastRoute?: boolean | undefined;
  readonly people?: readonly RawPerson[] | undefined;
  readonly places?: readonly Place[] | undefined;
  readonly events?: readonly RawEvent[] | undefined;
  readonly narratives?: readonly Narrative[] | undefined;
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

export interface SeoRecipeIngredientObject {
  readonly quantity?: string | null | undefined;
  readonly unit?: string | null | undefined;
  readonly item: string;
  readonly note?: string | null | undefined;
  readonly group?: string | null | undefined;
}

export type SeoRecipeIngredientInput = string | SeoRecipeIngredientObject;

export interface SeoRecipeStepObject {
  readonly instruction: string;
  readonly note?: string | null | undefined;
}

export type SeoRecipeStepInput = string | SeoRecipeStepObject;

export interface SeoRecipeJsonLdInput {
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly ingredients?: readonly SeoRecipeIngredientInput[] | undefined;
  readonly steps?: readonly SeoRecipeStepInput[] | undefined;
  readonly prepMinutes?: number | null | undefined;
  readonly cookMinutes?: number | null | undefined;
  readonly servings?: string | null | undefined;
  readonly course?: string | null | undefined;
  readonly tags?: readonly string[] | undefined;
  /** Optional raw person record for recipe attribution; evaluated fail-closed via `isPersonPubliclyIndexable`. */
  readonly authorPerson?: RawPerson | null | undefined;
  /** Pre-filtered deceased author display name (omitted when `authorRedacted` is true or `authorPerson` is living). */
  readonly authorName?: string | null | undefined;
  /** True when the attributed person was living or redacted; forces omission of `author`. */
  readonly authorRedacted?: boolean | undefined;
}

export interface BuildRecipeJsonLdOptions {
  readonly recipe: SeoRecipeJsonLdInput;
  readonly canonicalUrl: string;
  readonly siteConfig?: KinloomSiteConfig | null | undefined;
  readonly privacyConfig?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear?: number | undefined;
  readonly imageUrl?: string | undefined;
}

export interface SeoStoryJsonLdInput {
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly publishedAt?: string | null | undefined;
  /** Pre-filtered story author display name (omitted when matching a living person or `'Living'`). */
  readonly author?: string | null | undefined;
  /** Optional raw person record for story author attribution; evaluated fail-closed via `isPersonPubliclyIndexable`. */
  readonly authorPerson?: RawPerson | null | undefined;
  /** Optional raw person record for the story subject; evaluated fail-closed via `isPersonPubliclyIndexable`. */
  readonly subjectPerson?: RawPerson | null | undefined;
  /** Optional living-person name scrubber pattern applied defensively to text and author fields. */
  readonly livingNamePattern?: RegExp | null | undefined;
  /** True when the story was redacted for living-person privacy; forces `null` return and `WebSite` fallback. */
  readonly redacted?: boolean | undefined;
}

export interface BuildArticleJsonLdOptions {
  readonly story: SeoStoryJsonLdInput;
  readonly canonicalUrl: string;
  readonly siteConfig?: KinloomSiteConfig | null | undefined;
  readonly privacyConfig?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear?: number | undefined;
  readonly imageUrl?: string | undefined;
}

export interface SeoBookWorkExampleInput {
  readonly format: 'portrait-pdf' | 'landscape-pdf' | 'epub';
  readonly name: string;
  readonly url: string;
  readonly bookFormat:
    | 'https://schema.org/EBook'
    | 'https://schema.org/Hardcover'
    | 'https://schema.org/Paperback';
  readonly encodingFormat?: 'application/pdf' | 'application/epub+zip' | undefined;
  readonly numberOfPages?: number | undefined;
}

/**
 * Pre-filtered published Family Book payload for Schema.org `Book` JSON-LD.
 * Living-person privacy filter: callers must never supply `edition: 'private'` manifests
 * for public HTML head output; `buildBookJsonLd` strips manifest-specific details if
 * `edition === 'private'` as defense-in-depth.
 */
export interface SeoBookJsonLdInput {
  readonly name?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly datePublished?: string | null | undefined;
  readonly numberOfPages?: number | undefined;
  readonly bookFormat?:
    | 'https://schema.org/EBook'
    | 'https://schema.org/Hardcover'
    | 'https://schema.org/Paperback'
    | undefined;
  readonly imageUrl?: string | null | undefined;
  readonly edition?: 'public' | 'private' | undefined;
  readonly workExample?: readonly SeoBookWorkExampleInput[] | undefined;
}

export interface BuildBookJsonLdOptions {
  readonly book?: SeoBookJsonLdInput | null | undefined;
  readonly siteConfig?: KinloomSiteConfig | null | undefined;
  readonly canonicalUrl: string;
  readonly imageUrl?: string | undefined;
}

export interface SeoPodcastEpisodeJsonLdInput {
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly canonicalPath: string;
  readonly durationSeconds?: number | null | undefined;
  readonly pubDateIso?: string | null | undefined;
  readonly author?: string | null | undefined;
}

export interface BuildPodcastSeriesJsonLdOptions {
  readonly episodes: readonly SeoPodcastEpisodeJsonLdInput[];
  readonly canonicalUrl: string;
  readonly siteConfig?: KinloomSiteConfig | null | undefined;
  readonly imageUrl?: string | undefined;
  readonly webFeedUrl?: string | undefined;
}

/**
 * Pre-filtered archival reading document payload for Schema.org `DigitalDocument` JSON-LD.
 * Living-person privacy filter: callers must redact living-linked documents before calling;
 * `buildReadingDocumentJsonLd` also fails closed when `redacted === true`, omits `'Living'`
 * authors, and scrubs names when `livingNamePattern` is supplied.
 */
export interface SeoReadingDocumentJsonLdInput {
  readonly sourceId: string;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly author?: string | null | undefined;
  readonly provenance?: string | null | undefined;
  readonly page?: number | null | undefined;
  readonly pageLabel?: string | null | undefined;
  readonly totalPages?: number | null | undefined;
  /** Optional living-person name scrubber pattern applied defensively to text and author fields. */
  readonly livingNamePattern?: RegExp | null | undefined;
  /** True when the reading document was redacted for living-person privacy; forces `null` return. */
  readonly redacted?: boolean | undefined;
}

export interface BuildReadingDocumentJsonLdOptions {
  readonly readingDocument: SeoReadingDocumentJsonLdInput;
  readonly canonicalUrl: string;
  readonly siteConfig?: KinloomSiteConfig | null | undefined;
  readonly imageUrl?: string | undefined;
}

export interface BuildRouteJsonLdOptions {
  readonly siteConfig?: KinloomSiteConfig | null | undefined;
  readonly route: SeoRouteDescriptor;
  readonly canonicalUrl: string;
  readonly person?: RawPerson | null | undefined;
  readonly place?: Place | null | undefined;
  readonly recipe?: SeoRecipeJsonLdInput | null | undefined;
  readonly story?: SeoStoryJsonLdInput | null | undefined;
  readonly book?: SeoBookJsonLdInput | null | undefined;
  readonly readingDocument?: SeoReadingDocumentJsonLdInput | null | undefined;
  readonly podcastEpisodes?: readonly SeoPodcastEpisodeJsonLdInput[] | null | undefined;
  readonly podcastWebFeedUrl?: string | undefined;
  readonly privacyConfig?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear?: number | undefined;
  readonly imageUrl?: string | undefined;
}

const ISO_DATE_PATTERN = /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/;
const ISO_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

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
  const cleanPath = trimmed.replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  if (!cleanPath) {
    return `${normalizedBase}/`;
  }
  if (/(?:^|\/)(?:\.\.|%2e%2e)(?:\/|$)|[\\\0]/i.test(cleanPath)) {
    throw new RangeError(`Invalid routePath '${routePath}'. Path traversal segments are not allowed.`);
  }
  return `${normalizedBase}/${cleanPath}`;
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

function addPlaceWithAncestors(
  placeId: string | null | undefined,
  placesById: ReadonlyMap<string, Place>,
  target: Set<string>
): void {
  let current = placeId?.trim() || null;
  const visited = new Set<string>();
  while (current && !visited.has(current)) {
    visited.add(current);
    target.add(current);
    current = placesById.get(current)?.parent_id?.trim() || null;
  }
}

function filterPublicIndexablePlacesWithLivingPeople(options: {
  readonly places: readonly Place[];
  readonly livingPersonIds: ReadonlySet<string>;
  readonly effectiveLivingPeople: readonly RawPerson[];
  readonly events?: readonly RawEvent[] | undefined;
  readonly narratives?: readonly Narrative[] | undefined;
}): Place[] {
  const { places, livingPersonIds, effectiveLivingPeople, events, narratives } = options;
  if (places.length === 0) {
    return [];
  }

  if (livingPersonIds.size === 0) {
    return places.filter((place) => (place.slug?.trim() || place.id.trim()).length > 0);
  }

  const placesById = new Map<string, Place>();
  for (const place of places) {
    placesById.set(place.id, place);
  }

  const livingReferencedPlaceIds = new Set<string>();
  const publicReferencedPlaceIds = new Set<string>();

  if (events) {
    for (const ev of events) {
      const touchesLiving = ev.participants.some((participant) => livingPersonIds.has(participant.person_id));
      const target = touchesLiving ? livingReferencedPlaceIds : publicReferencedPlaceIds;
      addPlaceWithAncestors(ev.place_id, placesById, target);
      if (ev.alternate_places) {
        for (const alt of ev.alternate_places) {
          addPlaceWithAncestors(alt.place_id, placesById, target);
        }
      }
    }
  }

  if (narratives) {
    for (const narrative of narratives) {
      const touchesLiving =
        Boolean(narrative.subject_person_id && livingPersonIds.has(narrative.subject_person_id)) ||
        isLivingOnlyNarrative(narrative, livingPersonIds) ||
        narrative.person_ids.some((pid) => livingPersonIds.has(pid));
      const target = touchesLiving ? livingReferencedPlaceIds : publicReferencedPlaceIds;
      for (const placeId of narrative.place_ids) {
        addPlaceWithAncestors(placeId, placesById, target);
      }
    }
  }

  const livingPattern = compileLivingNamePattern(collectLivingNames(effectiveLivingPeople));

  return places.filter((place) => {
    const segment = place.slug?.trim() || place.id.trim();
    if (segment.length === 0) {
      return false;
    }
    if (livingReferencedPlaceIds.has(place.id) && !publicReferencedPlaceIds.has(place.id)) {
      return false;
    }
    if (livingPattern) {
      const fullName = place.full_name.trim();
      const shortName = place.name.trim();
      if (
        (fullName && scrubLivingNames(fullName, livingPattern) !== fullName) ||
        (shortName && scrubLivingNames(shortName, livingPattern) !== shortName)
      ) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Filters out living-only places (places referenced exclusively by living-person events or
 * narratives, or places whose names contain a living person's name) so living-only locations
 * never leak into public sitemaps.
 *
 * @remarks
 * Living-person privacy filter: evaluates raw `people`, `events`, and `narratives` fail-closed
 * via {@link isPersonPubliclyIndexable}. Places with zero events/narratives (standalone historical
 * gazetteer records) and places shared with deceased historical events remain indexable.
 */
export function filterPublicIndexablePlaces(options: {
  readonly places: readonly Place[];
  readonly people?: readonly RawPerson[] | undefined;
  readonly events?: readonly RawEvent[] | undefined;
  readonly narratives?: readonly Narrative[] | undefined;
  readonly privacyConfig?: Partial<PrivacyConfig> | null | undefined;
  readonly referenceYear?: number | undefined;
}): Place[] {
  const { places, people, events, narratives, privacyConfig, referenceYear } = options;
  if (places.length === 0) {
    return [];
  }

  const livingPersonIds = new Set<string>();
  const effectiveLivingPeople: RawPerson[] = [];
  if (people) {
    for (const person of people) {
      if (!isPersonPubliclyIndexable(person, privacyConfig, referenceYear)) {
        livingPersonIds.add(person.id);
        effectiveLivingPeople.push({ ...person, is_living: true });
      }
    }
  }

  return filterPublicIndexablePlacesWithLivingPeople({
    places,
    livingPersonIds,
    effectiveLivingPeople,
    events,
    narratives,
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

function toSchemaIsoDateTime(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  if (ISO_DATETIME_PATTERN.test(trimmed) && Number.isFinite(Date.parse(trimmed))) {
    return trimmed;
  }
  return toSchemaIsoDate(trimmed);
}

/**
 * Builds a deterministic UTF-8 XML sitemap (`urlset`) listing public index routes,
 * deceased people (using canonical slugs, filtered through {@link isPersonPubliclyIndexable}),
 * and non-living-only places (using canonical slugs, filtered through {@link filterPublicIndexablePlaces}).
 *
 * @remarks
 * Living-person privacy filter: raw or pre-filtered `people` arrays are always
 * re-filtered fail-closed via `isPersonLivingPublic` (`referenceYear ?? 0`), and
 * living-only places referenced exclusively by living-person events or narratives are
 * excluded when `events` / `narratives` are supplied.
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
  const shouldIncludeBooks =
    options.includeBooksRoute === true ||
    Boolean(options.siteConfig?.book) ||
    Boolean(options.siteConfig?.plugins?.includes(BOOK_PUBLISHING_PLUGIN_ID));
  const shouldIncludePodcast = options.includePodcastRoute === true;
  const routes =
    options.publicRoutes ??
    (shouldIncludeBooks ? [...DEFAULT_PUBLIC_SITEMAP_ROUTES, '/books'] : DEFAULT_PUBLIC_SITEMAP_ROUTES);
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
  if (shouldIncludePodcast) {
    pushUrl('/podcast');
  }

  const livingPersonIds = new Set<string>();
  const effectiveLivingPeople: RawPerson[] = [];
  if (options.people && options.people.length > 0) {
    const indexablePeople: { readonly person: RawPerson; readonly segment: string }[] = [];
    for (const person of options.people) {
      if (isPersonPubliclyIndexable(person, privacy, referenceYear)) {
        const segment = person.slug?.trim() || person.id.trim();
        if (segment.length > 0) {
          indexablePeople.push({ person, segment });
        }
      } else {
        livingPersonIds.add(person.id);
        effectiveLivingPeople.push({ ...person, is_living: true });
      }
    }
    indexablePeople.sort(
      (a, b) => fastLocaleCompare(a.segment, b.segment) || fastLocaleCompare(a.person.id, b.person.id)
    );
    for (const { segment } of indexablePeople) {
      pushUrl(`/person/${encodeURIComponent(segment)}`);
    }
  }

  if (options.places && options.places.length > 0) {
    const safePlaces = filterPublicIndexablePlacesWithLivingPeople({
      places: options.places,
      livingPersonIds,
      effectiveLivingPeople,
      events: options.events,
      narratives: options.narratives,
    });
    const indexablePlaces = safePlaces
      .map((place) => ({
        place,
        segment: place.slug?.trim() || place.id.trim(),
      }))
      .filter(({ segment }) => segment.length > 0)
      .sort((a, b) => fastLocaleCompare(a.segment, b.segment) || fastLocaleCompare(a.place.id, b.place.id));
    for (const { segment } of indexablePlaces) {
      pushUrl(`/place/${encodeURIComponent(segment)}`);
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

const RECIPE_COURSE_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  breakfast: 'Breakfast',
  appetizer: 'Appetizer',
  soup_salad: 'Soup & Salad',
  main: 'Main Dish',
  side: 'Side Dish',
  bread: 'Bread & Baking',
  dessert: 'Dessert',
  beverage: 'Beverage',
  preserve: 'Preserve & Pantry',
};

function formatIso8601DurationMinutes(minutes: number | null | undefined): string | null {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) {
    return null;
  }
  const rounded = Math.floor(minutes);
  if (rounded <= 0) {
    return null;
  }
  const hours = Math.floor(rounded / 60);
  const remainingMinutes = rounded % 60;
  if (hours > 0 && remainingMinutes > 0) {
    return `PT${hours}H${remainingMinutes}M`;
  }
  if (hours > 0) {
    return `PT${hours}H`;
  }
  return `PT${remainingMinutes}M`;
}

function formatRecipeIngredient(ingredient: SeoRecipeIngredientInput): string | null {
  if (typeof ingredient === 'string') {
    const trimmed = ingredient.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  const item = ingredient.item.trim();
  if (!item) {
    return null;
  }
  const quantity = ingredient.quantity?.trim() ?? '';
  const unit = ingredient.unit?.trim() ?? '';
  const note = ingredient.note?.trim() ?? '';
  const main = [quantity, unit, item].filter((part) => part.length > 0).join(' ');
  return note ? `${main}, ${note}` : main;
}

function formatRecipeStep(step: SeoRecipeStepInput): Record<string, unknown> | null {
  if (typeof step === 'string') {
    const trimmed = step.trim();
    return trimmed.length > 0 ? { '@type': 'HowToStep', text: trimmed } : null;
  }
  const instruction = step.instruction.trim();
  if (!instruction) {
    return null;
  }
  const note = step.note?.trim() ?? '';
  const text = note ? `${instruction} (${note})` : instruction;
  return { '@type': 'HowToStep', text };
}

function resolveRecipeCategory(course: string | null | undefined): string | null {
  const trimmed = course?.trim();
  if (!trimmed) {
    return null;
  }
  const lowered = trimmed.toLowerCase();
  if (lowered === 'other') {
    return null;
  }
  return RECIPE_COURSE_CATEGORY_LABELS[lowered] ?? trimmed;
}

/**
 * Builds a Schema.org `Recipe` JSON-LD object for a public heirloom recipe route,
 * or returns `null` when the recipe has no usable title.
 *
 * @remarks
 * Living-person privacy filter: `author` is evaluated fail-closed via
 * {@link isPersonPubliclyIndexable} whenever `authorPerson` is provided, and omitted
 * whenever `authorRedacted` is true or the attributed person is living or undated
 * without a death record. Callers must scrub living names from text fields via
 * `scrubLivingNames` prior to emission. Nutrition facts and ratings are intentionally
 * omitted.
 */
export function buildRecipeJsonLd(options: BuildRecipeJsonLdOptions): Record<string, unknown> | null {
  const { recipe } = options;
  const name = recipe.title.trim();
  if (!name) {
    return null;
  }

  const description = recipe.description?.trim() || '';
  const imageUrl = options.imageUrl?.trim() || '';

  const recipeIngredient: string[] = [];
  if (recipe.ingredients) {
    for (const ingredient of recipe.ingredients) {
      const formatted = formatRecipeIngredient(ingredient);
      if (formatted) {
        recipeIngredient.push(formatted);
      }
    }
  }

  const recipeInstructions: Record<string, unknown>[] = [];
  if (recipe.steps) {
    for (const step of recipe.steps) {
      const formatted = formatRecipeStep(step);
      if (formatted) {
        recipeInstructions.push(formatted);
      }
    }
  }

  const prepMinutes =
    typeof recipe.prepMinutes === 'number' && Number.isFinite(recipe.prepMinutes) && recipe.prepMinutes > 0
      ? Math.floor(recipe.prepMinutes)
      : 0;
  const cookMinutes =
    typeof recipe.cookMinutes === 'number' && Number.isFinite(recipe.cookMinutes) && recipe.cookMinutes > 0
      ? Math.floor(recipe.cookMinutes)
      : 0;
  const prepTime = formatIso8601DurationMinutes(prepMinutes);
  const cookTime = formatIso8601DurationMinutes(cookMinutes);
  const totalTime =
    prepMinutes > 0 || cookMinutes > 0 ? formatIso8601DurationMinutes(prepMinutes + cookMinutes) : null;

  const recipeYield = recipe.servings?.trim() || '';
  const recipeCategory = resolveRecipeCategory(recipe.course);

  let keywords = '';
  if (recipe.tags && recipe.tags.length > 0) {
    const seenTags = new Set<string>();
    const cleanTags: string[] = [];
    for (const rawTag of recipe.tags) {
      const trimmed = rawTag.trim();
      const dedupeKey = trimmed.toLowerCase();
      if (trimmed.length > 0 && !seenTags.has(dedupeKey)) {
        seenTags.add(dedupeKey);
        cleanTags.push(trimmed);
      }
    }
    keywords = cleanTags.join(', ');
  }

  const privacy = options.privacyConfig ?? options.siteConfig?.privacy;
  const referenceYear = options.referenceYear ?? privacy?.referenceYear;
  let authorName: string | null = null;
  if (
    recipe.authorRedacted !== true &&
    recipe.authorPerson &&
    isPersonPubliclyIndexable(recipe.authorPerson, privacy, referenceYear)
  ) {
    const candidate = recipe.authorPerson.full_name.trim() || recipe.authorName?.trim() || null;
    if (candidate && candidate.toLowerCase() !== 'living') {
      authorName = candidate;
    }
  }

  return {
    '@context': 'https://schema.org',
    '@type': 'Recipe',
    name,
    url: options.canonicalUrl,
    ...(description ? { description } : {}),
    ...(imageUrl ? { image: imageUrl } : {}),
    ...(authorName ? { author: { '@type': 'Person', name: authorName } } : {}),
    ...(prepTime ? { prepTime } : {}),
    ...(cookTime ? { cookTime } : {}),
    ...(totalTime ? { totalTime } : {}),
    ...(recipeYield ? { recipeYield } : {}),
    ...(recipeCategory ? { recipeCategory } : {}),
    ...(keywords ? { keywords } : {}),
    ...(recipeIngredient.length > 0 ? { recipeIngredient } : {}),
    ...(recipeInstructions.length > 0 ? { recipeInstructions } : {}),
  };
}

/**
 * Builds a Schema.org `Article` JSON-LD object for a public illustrated story route,
 * or returns `null` when the story is redacted or has no usable headline.
 *
 * @remarks
 * Living-person privacy filter: `subjectPerson` (emitted as `about`) and optional
 * `authorPerson` are evaluated fail-closed via {@link isPersonPubliclyIndexable}.
 * When `livingNamePattern` is supplied, living names are scrubbed from `headline` and
 * `description`, and any `author` matching a living person is omitted.
 */
export function buildArticleJsonLd(options: BuildArticleJsonLdOptions): Record<string, unknown> | null {
  const { story } = options;
  if (story.redacted === true) {
    return null;
  }

  const livingPattern = story.livingNamePattern ?? null;
  const rawHeadline = story.title.trim();
  const headline = livingPattern ? scrubLivingNames(rawHeadline, livingPattern).trim() : rawHeadline;
  if (!headline) {
    return null;
  }

  const rawDescription = story.description?.trim() ?? '';
  const description =
    rawDescription && livingPattern ? scrubLivingNames(rawDescription, livingPattern).trim() : rawDescription;
  const imageUrl = options.imageUrl?.trim() || '';
  const datePublished = toSchemaIsoDateTime(story.publishedAt);

  const privacy = options.privacyConfig ?? options.siteConfig?.privacy;
  const referenceYear = options.referenceYear ?? privacy?.referenceYear;

  let authorName: string | null = null;
  if (story.authorPerson) {
    if (isPersonPubliclyIndexable(story.authorPerson, privacy, referenceYear)) {
      const candidate = story.authorPerson.full_name.trim() || story.author?.trim() || null;
      if (candidate && candidate.toLowerCase() !== 'living') {
        if (!livingPattern || scrubLivingNames(candidate, livingPattern) === candidate) {
          authorName = candidate;
        }
      }
    }
  } else if (story.author) {
    const candidate = story.author.trim();
    if (
      candidate.length > 0 &&
      candidate.toLowerCase() !== 'living' &&
      (!livingPattern || scrubLivingNames(candidate, livingPattern) === candidate)
    ) {
      authorName = candidate;
    }
  }

  let aboutName: string | null = null;
  if (story.subjectPerson && isPersonPubliclyIndexable(story.subjectPerson, privacy, referenceYear)) {
    const candidate = story.subjectPerson.full_name.trim();
    if (
      candidate.length > 0 &&
      candidate.toLowerCase() !== 'living' &&
      (!livingPattern || scrubLivingNames(candidate, livingPattern) === candidate)
    ) {
      aboutName = candidate;
    }
  }

  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline,
    url: options.canonicalUrl,
    ...(description ? { description } : {}),
    ...(imageUrl ? { image: imageUrl } : {}),
    ...(datePublished ? { datePublished } : {}),
    ...(authorName ? { author: { '@type': 'Person', name: authorName } } : {}),
    ...(aboutName ? { about: { '@type': 'Person', name: aboutName } } : {}),
  };
}

function formatIsoDurationSeconds(seconds: number | null | undefined): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const rounded = Math.round(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  let out = 'PT';
  if (hours > 0) {
    out += `${hours}H`;
  }
  if (minutes > 0) {
    out += `${minutes}M`;
  }
  if (secs > 0 || out === 'PT') {
    out += `${secs}S`;
  }
  return out;
}

function sanitizePublicPodcastFeedUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.searchParams.has('token')) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Builds Schema.org `PodcastSeries` JSON-LD for a public `/podcast` route with eligible
 * non-living episodes. Returns `null` when there are no eligible episodes.
 *
 * @remarks
 * Living-person privacy filter: callers must pass episodes already extracted via
 * `extractPodcastEpisodes` (which excludes all living-linked narratives and scrubs living
 * relatives' names). Personal RSS tokens (`?token=`) are strictly rejected from `webFeed`.
 */
export function buildPodcastSeriesJsonLd(
  options: BuildPodcastSeriesJsonLdOptions
): Record<string, unknown> | null {
  if (options.episodes.length === 0) {
    return null;
  }

  let canonicalOrigin: string | null = null;
  try {
    canonicalOrigin = new URL(options.canonicalUrl).origin;
  } catch {
    canonicalOrigin = null;
  }

  const siteTitle = options.siteConfig?.site.title?.trim() || 'Family Archive';
  const name = `${siteTitle} Podcast`;
  const description = `Listen to narrated biographies and family stories from ${siteTitle}.`;
  const imageUrl = options.imageUrl?.trim() || null;
  const webFeed = sanitizePublicPodcastFeedUrl(options.webFeedUrl);

  const episodeItems: Record<string, unknown>[] = [];
  for (const episode of options.episodes) {
    const epTitle = episode.title.trim();
    if (!epTitle) {
      continue;
    }
    const epDescription = episode.description?.trim() || null;
    let epUrl: string | null = null;
    const rawCanonicalPath = episode.canonicalPath.trim();
    if (canonicalOrigin && rawCanonicalPath) {
      try {
        const candidatePath = rawCanonicalPath.startsWith('/') ? rawCanonicalPath : `/${rawCanonicalPath}`;
        const parsed = new URL(candidatePath, canonicalOrigin);
        if (
          parsed.origin === canonicalOrigin &&
          (parsed.protocol === 'https:' || parsed.protocol === 'http:')
        ) {
          epUrl = parsed.toString();
        }
      } catch {
        epUrl = null;
      }
    }
    const timeRequired = formatIsoDurationSeconds(episode.durationSeconds);
    const datePublished =
      episode.pubDateIso &&
      (ISO_DATETIME_PATTERN.test(episode.pubDateIso.trim()) ||
        ISO_DATE_PATTERN.test(episode.pubDateIso.trim()))
        ? episode.pubDateIso.trim()
        : null;

    episodeItems.push({
      '@type': 'PodcastEpisode',
      name: epTitle,
      ...(epDescription ? { description: epDescription } : {}),
      ...(epUrl ? { url: epUrl } : {}),
      ...(datePublished ? { datePublished } : {}),
      ...(timeRequired ? { timeRequired } : {}),
    });
  }

  if (episodeItems.length === 0) {
    return null;
  }

  return {
    '@context': 'https://schema.org',
    '@type': 'PodcastSeries',
    name,
    description,
    url: options.canonicalUrl,
    ...(imageUrl ? { image: imageUrl } : {}),
    ...(webFeed ? { webFeed } : {}),
    episode: episodeItems,
  };
}

/**
 * Builds Schema.org `Book` JSON-LD for `/books`.
 *
 * @remarks
 * Living-person privacy filter: expects pre-filtered public manifest metadata. If
 * `book.edition === 'private'` is passed defensively, all manifest-derived fields
 * (`datePublished`, `numberOfPages`, `workExample`, custom `name`/`description`) are
 * suppressed so private-edition details never leak into public HTML.
 */
export function buildBookJsonLd(options: BuildBookJsonLdOptions): Record<string, unknown> {
  const siteTitle =
    options.siteConfig?.brand?.title?.trim() || options.siteConfig?.site.title?.trim() || 'Family Archive';
  const safeBook = options.book?.edition === 'public' ? options.book : null;
  const name = safeBook?.name?.trim() || `${siteTitle} — Family Book`;
  const description = safeBook?.description?.trim() || `Archival family book editions for ${siteTitle}.`;
  const imageUrl = safeBook?.imageUrl?.trim() || options.imageUrl?.trim() || '';
  const datePublished = toSchemaIsoDateTime(safeBook?.datePublished);
  const numberOfPages =
    typeof safeBook?.numberOfPages === 'number' &&
    Number.isInteger(safeBook.numberOfPages) &&
    safeBook.numberOfPages > 0
      ? safeBook.numberOfPages
      : undefined;
  const bookFormat = safeBook?.bookFormat ?? 'https://schema.org/EBook';

  const workExamples = (safeBook?.workExample ?? [])
    .filter((entry) => entry.name.trim().length > 0 && entry.url.trim().length > 0)
    .map((entry) => ({
      '@type': 'Book',
      name: entry.name.trim(),
      url: entry.url.trim(),
      bookFormat: entry.bookFormat,
      ...(entry.encodingFormat ? { encodingFormat: entry.encodingFormat } : {}),
      ...(typeof entry.numberOfPages === 'number' &&
      Number.isInteger(entry.numberOfPages) &&
      entry.numberOfPages > 0
        ? { numberOfPages: entry.numberOfPages }
        : {}),
    }));

  return {
    '@context': 'https://schema.org',
    '@type': 'Book',
    name,
    url: options.canonicalUrl,
    ...(description ? { description } : {}),
    ...(imageUrl ? { image: imageUrl } : {}),
    ...(datePublished ? { datePublished } : {}),
    ...(numberOfPages !== undefined ? { numberOfPages } : {}),
    bookFormat,
    ...(workExamples.length > 0 ? { workExample: workExamples } : {}),
  };
}

/**
 * Builds a Schema.org `DigitalDocument` JSON-LD object for a public archival reading
 * document route (`/evidence/<sourceId>`), or returns `null` when redacted or lacking a title.
 *
 * @remarks
 * Living-person privacy filter: fails closed when `readingDocument.redacted === true`, omits
 * `'Living'` authors, and scrubs living relatives' names from title, description, provenance,
 * and author when `livingNamePattern` is supplied.
 */
export function buildReadingDocumentJsonLd(
  options: BuildReadingDocumentJsonLdOptions
): Record<string, unknown> | null {
  const { readingDocument } = options;
  if (readingDocument.redacted === true) {
    return null;
  }

  const livingPattern = readingDocument.livingNamePattern ?? null;
  const scrub = (value: string | null | undefined): string => {
    const trimmed = value?.trim() ?? '';
    if (!trimmed) {
      return '';
    }
    return livingPattern ? scrubLivingNames(trimmed, livingPattern).trim() : trimmed;
  };

  const name = scrub(readingDocument.title);
  if (!name) {
    return null;
  }

  const identifier = readingDocument.sourceId.trim();
  const description = scrub(readingDocument.description) || scrub(readingDocument.provenance);
  const imageUrl = options.imageUrl?.trim() || '';
  const rawAuthor = readingDocument.author?.trim() ?? '';
  const authorName =
    rawAuthor.length > 0 &&
    rawAuthor.toLowerCase() !== 'living' &&
    (!livingPattern || scrubLivingNames(rawAuthor, livingPattern) === rawAuthor)
      ? rawAuthor
      : '';
  const siteTitle = options.siteConfig?.brand?.title?.trim() || options.siteConfig?.site.title?.trim() || '';

  return {
    '@context': 'https://schema.org',
    '@type': 'DigitalDocument',
    name,
    ...(identifier ? { identifier } : {}),
    url: options.canonicalUrl,
    ...(description ? { description } : {}),
    ...(imageUrl ? { image: imageUrl } : {}),
    ...(authorName ? { author: { '@type': 'Person', name: authorName } } : {}),
    ...(siteTitle ? { isPartOf: { '@type': 'WebSite', name: siteTitle } } : {}),
  };
}

/**
 * Builds route-appropriate Schema.org JSON-LD for public HTML routes (`/`, `/tree`,
 * `/map`, `/kinship`, deceased `/person/:slug`, `/place/:slug`, `/recipes/:slug`,
 * `/stories/:slug`, `/evidence/:sourceId`, `/books`, and `/podcast`).
 *
 * @remarks
 * Living-person privacy filter: living or undated people without a death record never
 * produce `Person` JSON-LD (falling back to generic `WebSite` JSON-LD), are omitted
 * from `Recipe` `author` and `Article` `author`/`about` attribution, redacted
 * stories and reading documents fall back to generic `WebSite` JSON-LD, private-edition
 * book manifests never emit manifest-specific fields, and `/podcast` emits `PodcastSeries`
 * only for public archives with eligible non-living episodes.
 */
export function buildRouteJsonLd(options: BuildRouteJsonLdOptions): Record<string, unknown> {
  if (options.route.kind === 'books') {
    return buildBookJsonLd({
      book: options.book,
      siteConfig: options.siteConfig,
      canonicalUrl: options.canonicalUrl,
      imageUrl: options.imageUrl,
    });
  }

  if (options.route.kind === 'evidence' && options.route.read && options.readingDocument) {
    const readingJsonLd = buildReadingDocumentJsonLd({
      readingDocument: options.readingDocument,
      canonicalUrl: options.canonicalUrl,
      siteConfig: options.siteConfig,
      imageUrl: options.imageUrl,
    });
    if (readingJsonLd) {
      return readingJsonLd;
    }
  }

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

  if (options.route.kind === 'recipe' && options.recipe) {
    const recipeJsonLd = buildRecipeJsonLd({
      recipe: options.recipe,
      canonicalUrl: options.canonicalUrl,
      siteConfig: options.siteConfig,
      privacyConfig: options.privacyConfig,
      referenceYear: options.referenceYear,
      imageUrl: options.imageUrl,
    });
    if (recipeJsonLd) {
      return recipeJsonLd;
    }
  }

  if (options.route.kind === 'story' && options.story) {
    const articleJsonLd = buildArticleJsonLd({
      story: options.story,
      canonicalUrl: options.canonicalUrl,
      siteConfig: options.siteConfig,
      privacyConfig: options.privacyConfig,
      referenceYear: options.referenceYear,
      imageUrl: options.imageUrl,
    });
    if (articleJsonLd) {
      return articleJsonLd;
    }
  }

  if (options.route.kind === 'podcast' && options.podcastEpisodes && options.podcastEpisodes.length > 0) {
    const podcastJsonLd = buildPodcastSeriesJsonLd({
      episodes: options.podcastEpisodes,
      canonicalUrl: options.canonicalUrl,
      siteConfig: options.siteConfig,
      imageUrl: options.imageUrl,
      webFeedUrl: options.podcastWebFeedUrl,
    });
    if (podcastJsonLd) {
      return podcastJsonLd;
    }
  }

  return buildWebSiteJsonLd({
    siteConfig: options.siteConfig,
    canonicalUrl: options.canonicalUrl,
    imageUrl: options.imageUrl,
  });
}
