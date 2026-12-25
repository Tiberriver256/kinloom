import {
  type AssetHandler,
  type BookOgFormat,
  type Clock,
  type EntityReadStore,
  isOgPersonRedacted,
  type KinloomSiteConfig,
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  LIGHTBOX_ITEM_QUERY_PARAM,
  type OgAudioEpisodeMetadataInput,
  type OgBookMetadataInput,
  type OgKinshipMetadataInput,
  type OgMediaMetadataInput,
  type OgReadingDocumentMetadataInput,
  type OgRecipeMetadataInput,
  type OgStoryMetadataInput,
  type Place,
  parseEntityPayload,
  parseReadingDocumentPathSegment,
  type RawPerson,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import { hmacSignBase64Url, hmacVerifyBase64Url } from '../crypto.js';
import {
  type OgEntityStore,
  resolvePluginOgContentForRoute,
  resolveSafeAudioEpisodeForOg,
  resolveSafeReadingDocumentForOg,
  resolveSafeStoryForOg,
  sanitizeOgAudioTimestamp,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
  sanitizeOgBranchValue,
  sanitizeOgEraValue,
  sanitizeOgEvidenceTab,
  sanitizeOgQueryValue,
  sanitizeOgReadingPage,
  sanitizeOgReadingSourceId,
  sanitizeOgTreeSurface,
  sanitizeOgYearValue,
} from './ogContentResolvers.js';
import { resolveKinshipOgSummary } from './ogKinshipResolver.js';
import { resolveSafeMediaForOg } from './ogMediaResolver.js';
import type { KinloomServerPlugin, KinloomServerPorts, ResolvedPluginOgContent } from './pluginLifecycle.js';

export const OG_PREVIEW_QUERY_PARAM = 'og' as const;

const OG_PREVIEW_KEY_VERSION = 'v1' as const;
const OG_PREVIEW_HMAC_PREFIX = 'kinloom:og-preview:v1:';
const OG_PREVIEW_KEY_RE = /^v1\.[A-Za-z0-9_-]{43}$/;

export type OgPreviewTarget =
  | { readonly kind: 'person'; readonly id: string }
  | { readonly kind: 'place'; readonly id: string }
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
  | {
      readonly kind: 'kinship';
      readonly from?: string | undefined;
      readonly to?: string | undefined;
    }
  | { readonly kind: 'stories' }
  | { readonly kind: 'story'; readonly slug: string }
  | { readonly kind: 'recipes' }
  | { readonly kind: 'recipe'; readonly slug: string }
  | {
      readonly kind: 'books';
      readonly format?: BookOgFormat | undefined;
      readonly volume?: number | undefined;
    }
  | {
      readonly kind: 'podcast';
      readonly audio?: string | undefined;
      readonly t?: number | undefined;
    }
  | {
      readonly kind: 'time';
      readonly year?: string | undefined;
      readonly era?: string | undefined;
    }
  | {
      readonly kind: 'evidence';
      readonly tab?: string | undefined;
      readonly read?: string | undefined;
      readonly page?: number | undefined;
    }
  | { readonly kind: 'places' }
  | {
      readonly kind: 'media';
      readonly id: string;
      readonly callout?: string | undefined;
    };

export type ResolvedOgPreviewTarget =
  | {
      readonly status: 'eligible';
      readonly target: OgPreviewTarget;
      readonly person?: RawPerson;
      readonly place?: Place;
      readonly focusPerson?: RawPerson;
      readonly anchorPerson?: RawPerson;
      readonly fromPerson?: RawPerson;
      readonly toPerson?: RawPerson;
      readonly kinship?: OgKinshipMetadataInput;
      readonly story?: OgStoryMetadataInput;
      readonly recipe?: OgRecipeMetadataInput;
      readonly pluginRecipe?: ResolvedPluginOgContent;
      readonly media?: OgMediaMetadataInput;
      readonly mediaVignetteCandidates?: readonly string[];
      readonly audioEpisode?: OgAudioEpisodeMetadataInput;
      readonly readingDocument?: OgReadingDocumentMetadataInput;
      readonly book?: OgBookMetadataInput;
      readonly pluginBook?: ResolvedPluginOgContent;
    }
  | { readonly status: 'living' }
  | { readonly status: 'ineligible' };

export function isWellFormedOgPreviewKey(raw: string | null | undefined): raw is string {
  return typeof raw === 'string' && OG_PREVIEW_KEY_RE.test(raw);
}

function extractCanonicalTargetQueryEntries(target: OgPreviewTarget): Array<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  const push = (key: string, value: string | undefined): void => {
    if (value) {
      entries.push([key, value]);
    }
  };

  if (target.kind === 'tree') {
    push('anchor', sanitizeOgQueryValue(target.anchor));
    push('branch', sanitizeOgQueryValue(target.branch));
    push('focus', sanitizeOgQueryValue(target.focus));
    push('surface', target.surface === 'fan' ? 'fan' : undefined);
  } else if (target.kind === 'map') {
    push('era', sanitizeOgQueryValue(target.era));
    push('person', sanitizeOgQueryValue(target.person));
    push('place', sanitizeOgQueryValue(target.place));
    push('year', sanitizeOgYearValue(target.year));
  } else if (target.kind === 'kinship') {
    push('from', sanitizeOgQueryValue(target.from));
    push('to', sanitizeOgQueryValue(target.to));
  } else if (target.kind === 'time') {
    push('era', sanitizeOgQueryValue(target.era));
    push('year', sanitizeOgYearValue(target.year));
  } else if (target.kind === 'evidence') {
    const read = sanitizeOgReadingSourceId(target.read);
    const page = read ? sanitizeOgReadingPage(target.page) : undefined;
    push('page', page !== undefined ? String(page) : undefined);
    push('read', read);
    push('tab', read ? undefined : sanitizeOgEvidenceTab(target.tab));
  } else if (target.kind === 'media') {
    push('callout', sanitizeOgQueryValue(target.callout));
  } else if (target.kind === 'books') {
    push('format', sanitizeOgBookFormat(target.format));
    const safeVolume = sanitizeOgBookVolume(target.volume);
    push('volume', safeVolume !== undefined ? String(safeVolume) : undefined);
  } else if (target.kind === 'podcast') {
    const safeAudio = sanitizeOgQueryValue(target.audio);
    push('audio', safeAudio);
    const safeT = safeAudio ? sanitizeOgAudioTimestamp(target.t) : undefined;
    push('t', safeT !== undefined ? String(safeT) : undefined);
  }

  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return entries;
}

/**
 * Builds a `URLSearchParams` strictly from the verified canonical query fields on an
 * `OgPreviewTarget` (never from raw request parameters). Returns `undefined` when the
 * target carries no canonical query parameters.
 */
export function ogPreviewTargetToSearchParams(target: OgPreviewTarget): URLSearchParams | undefined {
  const entries = extractCanonicalTargetQueryEntries(target);
  if (entries.length === 0) {
    return undefined;
  }
  const params = new URLSearchParams();
  for (const [key, value] of entries) {
    params.set(key, value);
  }
  return params;
}

export function serializeOgPreviewTarget(target: OgPreviewTarget): string {
  let base: string;
  switch (target.kind) {
    case 'person':
      base = `person:${target.id.trim()}`;
      break;
    case 'place':
      base = `place:${target.id.trim()}`;
      break;
    case 'story':
      base = `story:${target.slug.trim()}`;
      break;
    case 'recipe':
      base = `recipe:${target.slug.trim()}`;
      break;
    case 'media':
      base = `media:${target.id.trim()}`;
      break;
    case 'tree':
    case 'map':
    case 'kinship':
    case 'stories':
    case 'recipes':
    case 'books':
    case 'podcast':
    case 'time':
    case 'evidence':
    case 'places':
      base = target.kind;
      break;
  }

  const params = ogPreviewTargetToSearchParams(target);
  const qs = params?.toString() ?? '';
  return qs ? `${base}?${qs}` : base;
}

function buildHmacPayload(target: OgPreviewTarget): string {
  return `${OG_PREVIEW_HMAC_PREFIX}${serializeOgPreviewTarget(target)}`;
}

/**
 * Signs a domain-separated, target-bound HMAC-SHA256 OG preview key (`v1.<base64url>`).
 * Grants access only to the matching entity or view OG HTML metadata and OG PNG card.
 */
export async function signOgPreviewKey(target: OgPreviewTarget, secret: string): Promise<string> {
  const sig = await hmacSignBase64Url(secret, buildHmacPayload(target));
  return `${OG_PREVIEW_KEY_VERSION}.${sig}`;
}

/**
 * Constant-time WebCrypto HMAC-SHA256 verification for an OG preview key, supporting
 * zero-downtime secret rotation via optional `previousSessionSecret`.
 */
export async function verifyOgPreviewKey(params: {
  readonly key: string | null | undefined;
  readonly target: OgPreviewTarget;
  readonly sessionSecret: string;
  readonly previousSessionSecret?: string | undefined;
}): Promise<boolean> {
  if (!isWellFormedOgPreviewKey(params.key)) {
    return false;
  }
  const sig = params.key.slice(OG_PREVIEW_KEY_VERSION.length + 1);
  const payload = buildHmacPayload(params.target);
  if (await hmacVerifyBase64Url(params.sessionSecret, payload, sig)) {
    return true;
  }
  if (params.previousSessionSecret && params.previousSessionSecret.length > 0) {
    return hmacVerifyBase64Url(params.previousSessionSecret, payload, sig);
  }
  return false;
}

export function appendOgPreviewKeyToUrl(urlOrPath: string, key: string): string {
  const separator = urlOrPath.includes('?') ? '&' : '?';
  return `${urlOrPath}${separator}${OG_PREVIEW_QUERY_PARAM}=${encodeURIComponent(key)}`;
}

/**
 * Fail-closed living-person check shared by OG key minting, HTML head rewriting,
 * and dynamic `/og/person/:id.png` image serving.
 */
export function isPersonLivingForOg(
  person: Pick<RawPerson, 'is_living' | 'birth_edtf' | 'death_edtf'> & Partial<Pick<RawPerson, 'full_name'>>,
  siteConfig: KinloomSiteConfig,
  clock?: Clock | undefined
): boolean {
  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
  return isOgPersonRedacted(
    {
      is_living: person.is_living,
      full_name: person.full_name ?? '',
      birth_edtf: person.birth_edtf,
      death_edtf: person.death_edtf,
    },
    siteConfig.privacy,
    refYear
  );
}

const MAX_OG_PATH_SEGMENT_LENGTH = 128;
// biome-ignore lint/suspicious/noControlCharactersInRegex: reject ASCII control characters in OG route paths and decoded segments
const OG_PATH_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function safeDecodePathSegment(raw: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const trimmed = decoded.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_OG_PATH_SEGMENT_LENGTH ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    OG_PATH_CONTROL_CHAR_RE.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function normalizeSafeOgPathname(rawPathname: string): string | null {
  if (
    !rawPathname.startsWith('/') ||
    rawPathname.includes('//') ||
    rawPathname.includes('\\') ||
    OG_PATH_CONTROL_CHAR_RE.test(rawPathname)
  ) {
    return null;
  }
  let clean = rawPathname;
  if (clean.length > 1 && clean.endsWith('/')) {
    clean = clean.slice(0, -1);
  }
  const rawSegments = clean.slice(1).split('/');
  for (const segment of rawSegments) {
    if (segment === '.' || segment === '..') {
      return null;
    }
  }
  return clean;
}

export async function lookupActivePersonForOg(
  entityStore: Pick<EntityReadStore, 'getEntity'> & Partial<Pick<EntityReadStore, 'getEntityBySlug'>>,
  idOrSlug: string
): Promise<RawPerson | null> {
  if (entityStore.getEntityBySlug) {
    const bySlug = await entityStore.getEntityBySlug('person', idOrSlug);
    if (bySlug && !bySlug.deleted_at) {
      return parseEntityPayload('person', bySlug.data);
    }
    return null;
  }
  const byId = await entityStore.getEntity('person', idOrSlug);
  if (byId && !byId.deleted_at) {
    return parseEntityPayload('person', storedRecordToEntityPayload(byId));
  }
  return null;
}

export async function lookupActivePlaceForOg(
  entityStore: Pick<EntityReadStore, 'getEntity'> & Partial<Pick<EntityReadStore, 'getEntityBySlug'>>,
  idOrSlug: string
): Promise<Place | null> {
  if (entityStore.getEntityBySlug) {
    const bySlug = await entityStore.getEntityBySlug('place', idOrSlug);
    if (bySlug && !bySlug.deleted_at) {
      return parseEntityPayload('place', bySlug.data);
    }
    return null;
  }
  const byId = await entityStore.getEntity('place', idOrSlug);
  if (byId && !byId.deleted_at) {
    return parseEntityPayload('place', storedRecordToEntityPayload(byId));
  }
  return null;
}

/**
 * Resolves a route pathname (and optional query parameters) to a canonical non-site OG preview
 * target and enforces fail-closed living-person refusal across entity routes, stories, recipes,
 * and person-referencing filter parameters (`focus`, `person`, `from`, `to`).
 */
async function resolveEvidenceReadingPreviewTarget(params: {
  readonly rawSourceId: string;
  readonly searchParams?: URLSearchParams | undefined;
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly clock?: Clock | undefined;
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin?: string | undefined;
}): Promise<ResolvedOgPreviewTarget> {
  const readId = sanitizeOgReadingSourceId(params.rawSourceId);
  if (!readId) {
    return { status: 'ineligible' };
  }
  const rawPage = params.searchParams?.get('page');
  const requestedPage =
    rawPage !== null && rawPage !== undefined && rawPage.trim().length > 0
      ? sanitizeOgReadingPage(rawPage)
      : undefined;
  if (rawPage !== null && rawPage !== undefined && rawPage.trim().length > 0 && requestedPage === undefined) {
    return { status: 'ineligible' };
  }
  const refYear = params.siteConfig.privacy.referenceYear ?? params.clock?.currentYear();
  const resolvedReading = await resolveSafeReadingDocumentForOg({
    sourceId: readId,
    page: requestedPage,
    assetHandler: params.assetHandler,
    origin: params.origin ?? 'https://kinloom.local',
    entityStore: params.entityStore,
    siteConfig: params.siteConfig,
    referenceYear: refYear,
  });
  if (resolvedReading.status === 'redacted') {
    return { status: 'living' };
  }
  if (resolvedReading.status !== 'ok') {
    return { status: 'ineligible' };
  }
  const doc = resolvedReading.document;
  return {
    status: 'eligible',
    target: {
      kind: 'evidence',
      read: doc.sourceId,
      ...(requestedPage !== undefined && doc.page ? { page: doc.page } : {}),
    },
    readingDocument: doc,
  };
}

export async function resolveOgPreviewTargetForPath(params: {
  readonly pathname: string;
  readonly searchParams?: URLSearchParams | undefined;
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly clock?: Clock | undefined;
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin?: string | undefined;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly mode?: 'private' | 'public' | undefined;
  readonly skipExpensiveEnrichment?: boolean | undefined;
}): Promise<ResolvedOgPreviewTarget> {
  const { entityStore, siteConfig, clock, searchParams } = params;
  const clean = normalizeSafeOgPathname(params.pathname);
  if (!clean) {
    return { status: 'ineligible' };
  }

  if (clean === '/tree') {
    const surface = sanitizeOgTreeSurface(searchParams?.get('surface'), searchParams?.get('view'));
    const anchorParam = sanitizeOgQueryValue(searchParams?.get('anchor'));
    const focusParam = sanitizeOgQueryValue(searchParams?.get('focus'));
    const branch = sanitizeOgBranchValue(searchParams?.get('branch'), siteConfig);
    const [lookedUpFocus, lookedUpAnchor] = await Promise.all([
      focusParam ? lookupActivePersonForOg(entityStore, focusParam) : Promise.resolve(null),
      anchorParam ? lookupActivePersonForOg(entityStore, anchorParam) : Promise.resolve(null),
    ]);
    if (
      (lookedUpFocus && isPersonLivingForOg(lookedUpFocus, siteConfig, clock)) ||
      (lookedUpAnchor && isPersonLivingForOg(lookedUpAnchor, siteConfig, clock))
    ) {
      return { status: 'living' };
    }
    const focusPerson = lookedUpFocus ?? undefined;
    const anchorPerson = lookedUpAnchor ?? undefined;
    return {
      status: 'eligible',
      target: {
        kind: 'tree',
        ...(surface ? { surface } : {}),
        ...(anchorPerson ? { anchor: anchorPerson.id } : {}),
        ...(focusPerson ? { focus: focusPerson.id } : {}),
        ...(branch ? { branch } : {}),
      },
      ...(focusPerson ? { focusPerson } : {}),
      ...(anchorPerson ? { anchorPerson } : {}),
    };
  }

  if (clean === '/map') {
    const personParam = sanitizeOgQueryValue(searchParams?.get('person'));
    const placeParam = sanitizeOgQueryValue(searchParams?.get('place'));
    const era = sanitizeOgEraValue(searchParams?.get('era'), siteConfig);
    const year = sanitizeOgYearValue(searchParams?.get('year'));
    const [mapPerson, mapPlace] = await Promise.all([
      personParam ? lookupActivePersonForOg(entityStore, personParam) : Promise.resolve(null),
      placeParam ? lookupActivePlaceForOg(entityStore, placeParam) : Promise.resolve(null),
    ]);
    if (mapPerson && isPersonLivingForOg(mapPerson, siteConfig, clock)) {
      return { status: 'living' };
    }
    return {
      status: 'eligible',
      target: {
        kind: 'map',
        ...(mapPerson ? { person: mapPerson.id } : {}),
        ...(mapPlace ? { place: mapPlace.id } : {}),
        ...(era ? { era } : {}),
        ...(year ? { year } : {}),
      },
      ...(mapPerson ? { person: mapPerson } : {}),
      ...(mapPlace ? { place: mapPlace } : {}),
    };
  }

  if (clean === '/kinship') {
    const fromParam = sanitizeOgQueryValue(searchParams?.get('from'));
    const toParam = sanitizeOgQueryValue(searchParams?.get('to'));
    const [fromPerson, toPerson] = await Promise.all([
      fromParam ? lookupActivePersonForOg(entityStore, fromParam) : Promise.resolve(null),
      toParam ? lookupActivePersonForOg(entityStore, toParam) : Promise.resolve(null),
    ]);
    if (
      (fromPerson && isPersonLivingForOg(fromPerson, siteConfig, clock)) ||
      (toPerson && isPersonLivingForOg(toPerson, siteConfig, clock))
    ) {
      return { status: 'living' };
    }
    const bothResolved = Boolean(fromPerson && toPerson);
    const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
    const kinship =
      bothResolved && fromPerson && toPerson && !params.skipExpensiveEnrichment
        ? await resolveKinshipOgSummary({
            fromPerson,
            toPerson,
            entityStore,
            siteConfig,
            refYear,
          })
        : null;
    return {
      status: 'eligible',
      target: {
        kind: 'kinship',
        ...(bothResolved && fromPerson && toPerson ? { from: fromPerson.id, to: toPerson.id } : {}),
      },
      ...(bothResolved && fromPerson ? { fromPerson } : {}),
      ...(bothResolved && toPerson ? { toPerson } : {}),
      ...(kinship ? { kinship } : {}),
    };
  }

  if (clean === '/time') {
    const year = sanitizeOgYearValue(searchParams?.get('year'));
    const era = sanitizeOgEraValue(searchParams?.get('era'), siteConfig);
    return {
      status: 'eligible',
      target: {
        kind: 'time',
        ...(year ? { year } : {}),
        ...(era ? { era } : {}),
      },
    };
  }

  if (clean === '/evidence') {
    const itemParam = sanitizeOgQueryValue(searchParams?.get(LIGHTBOX_ITEM_QUERY_PARAM));
    if (itemParam) {
      const resolvedMedia = await resolveSafeMediaForOg({
        itemId: itemParam,
        calloutParam: searchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM),
        entityStore,
        siteConfig,
        clock,
        plugins: params.plugins,
        ports: params.ports,
        mode: params.mode,
      });
      if (resolvedMedia.status === 'redacted') {
        return { status: 'living' };
      }
      if (resolvedMedia.status === 'ok') {
        return {
          status: 'eligible',
          target: {
            kind: 'media',
            id: resolvedMedia.media.id,
            ...(resolvedMedia.calloutKey ? { callout: resolvedMedia.calloutKey } : {}),
          },
          media: resolvedMedia.media,
          mediaVignetteCandidates: resolvedMedia.vignetteCandidates,
        };
      }
    }
    const rawRead = searchParams?.get('read');
    if (rawRead !== null && rawRead !== undefined && rawRead.trim().length > 0) {
      return resolveEvidenceReadingPreviewTarget({
        rawSourceId: rawRead,
        searchParams,
        entityStore,
        siteConfig,
        clock,
        assetHandler: params.assetHandler,
        origin: params.origin,
      });
    }

    const tab = sanitizeOgEvidenceTab(searchParams?.get('tab'));
    return {
      status: 'eligible',
      target: {
        kind: 'evidence',
        ...(tab ? { tab } : {}),
      },
    };
  }

  if (clean === '/stories') {
    return { status: 'eligible', target: { kind: 'stories' } };
  }
  if (clean === '/recipes') {
    return { status: 'eligible', target: { kind: 'recipes' } };
  }
  if (clean === '/books') {
    const format = sanitizeOgBookFormat(searchParams?.get('format'));
    let volume = sanitizeOgBookVolume(searchParams?.get('volume'));
    let book: OgBookMetadataInput | undefined;
    let pluginBook: ResolvedPluginOgContent | undefined;

    if (params.mode !== 'private' && params.plugins && params.ports) {
      const resolvedBook = await resolvePluginOgContentForRoute({
        kind: 'books',
        slug: 'books',
        format,
        volume,
        canonicalUrl: params.origin ? `${params.origin}/books` : '/books',
        plugins: params.plugins,
        ports: params.ports,
        siteConfig,
        mode: params.mode ?? 'public',
        clock,
      });
      if (resolvedBook?.bookMetadata?.edition === 'public') {
        pluginBook = resolvedBook;
        book = resolvedBook.bookMetadata;
        const maxBound =
          book.selectedFormatTotalVolumes ??
          (format === 'epub' ? (book.epubTotalVolumes ?? book.totalVolumes) : book.totalVolumes);
        volume = sanitizeOgBookVolume(volume, maxBound);
      }
    }

    return {
      status: 'eligible',
      target: {
        kind: 'books',
        ...(format ? { format } : {}),
        ...(volume !== undefined ? { volume } : {}),
      },
      ...(book ? { book } : {}),
      ...(pluginBook ? { pluginBook } : {}),
    };
  }
  if (clean === '/podcast') {
    const audioParam = sanitizeOgQueryValue(searchParams?.get('audio'));
    if (audioParam) {
      const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
      const resolvedAudio = await resolveSafeAudioEpisodeForOg({
        audioParam,
        tParam: searchParams?.get('t'),
        entityStore,
        siteConfig,
        referenceYear: refYear,
      });
      if (resolvedAudio.status === 'redacted') {
        return { status: 'living' };
      }
      if (resolvedAudio.status === 'ok') {
        return {
          status: 'eligible',
          target: {
            kind: 'podcast',
            audio: resolvedAudio.episode.slug,
            ...(typeof resolvedAudio.episode.startSeconds === 'number'
              ? { t: resolvedAudio.episode.startSeconds }
              : {}),
          },
          audioEpisode: resolvedAudio.episode,
        };
      }
    }
    return { status: 'eligible', target: { kind: 'podcast' } };
  }
  if (clean === '/places') {
    return { status: 'eligible', target: { kind: 'places' } };
  }

  const segments = clean.slice(1).split('/');
  if (segments.length === 2 && segments[0] === 'evidence' && segments[1]) {
    const sourceId = parseReadingDocumentPathSegment(clean);
    if (!sourceId) {
      return { status: 'ineligible' };
    }
    return resolveEvidenceReadingPreviewTarget({
      rawSourceId: sourceId,
      searchParams,
      entityStore,
      siteConfig,
      clock,
      assetHandler: params.assetHandler,
      origin: params.origin,
    });
  }
  if (segments.length === 2 && segments[0] === 'media' && segments[1]) {
    const mediaId = safeDecodePathSegment(segments[1]);
    if (!mediaId) {
      return { status: 'ineligible' };
    }
    const resolvedMedia = await resolveSafeMediaForOg({
      itemId: mediaId,
      calloutParam: searchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM),
      entityStore,
      siteConfig,
      clock,
      plugins: params.plugins,
      ports: params.ports,
      mode: params.mode,
    });
    if (resolvedMedia.status === 'redacted') {
      return { status: 'living' };
    }
    if (resolvedMedia.status !== 'ok') {
      return { status: 'ineligible' };
    }
    return {
      status: 'eligible',
      target: {
        kind: 'media',
        id: resolvedMedia.media.id,
        ...(resolvedMedia.calloutKey ? { callout: resolvedMedia.calloutKey } : {}),
      },
      media: resolvedMedia.media,
      mediaVignetteCandidates: resolvedMedia.vignetteCandidates,
    };
  }

  if (segments.length === 2 && segments[0] === 'person' && segments[1]) {
    const idOrSlug = safeDecodePathSegment(segments[1]);
    if (!idOrSlug) {
      return { status: 'ineligible' };
    }
    const person = await lookupActivePersonForOg(entityStore, idOrSlug);
    if (!person) {
      return { status: 'ineligible' };
    }
    if (isPersonLivingForOg(person, siteConfig, clock)) {
      return { status: 'living' };
    }
    const itemParam = sanitizeOgQueryValue(searchParams?.get(LIGHTBOX_ITEM_QUERY_PARAM));
    if (itemParam) {
      const resolvedMedia = await resolveSafeMediaForOg({
        itemId: itemParam,
        calloutParam: searchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM),
        entityStore,
        siteConfig,
        clock,
        plugins: params.plugins,
        ports: params.ports,
        mode: params.mode,
      });
      if (resolvedMedia.status === 'redacted') {
        return { status: 'living' };
      }
      if (resolvedMedia.status === 'ok') {
        return {
          status: 'eligible',
          target: {
            kind: 'media',
            id: resolvedMedia.media.id,
            ...(resolvedMedia.calloutKey ? { callout: resolvedMedia.calloutKey } : {}),
          },
          person,
          media: resolvedMedia.media,
          mediaVignetteCandidates: resolvedMedia.vignetteCandidates,
        };
      }
    }
    const audioParam = sanitizeOgQueryValue(searchParams?.get('audio'));
    if (audioParam) {
      const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
      const resolvedAudio = await resolveSafeAudioEpisodeForOg({
        audioParam,
        tParam: searchParams?.get('t'),
        entityStore,
        siteConfig,
        referenceYear: refYear,
      });
      if (resolvedAudio.status === 'redacted') {
        return { status: 'living' };
      }
      if (resolvedAudio.status === 'ok') {
        return {
          status: 'eligible',
          target: {
            kind: 'podcast',
            audio: resolvedAudio.episode.slug,
            ...(typeof resolvedAudio.episode.startSeconds === 'number'
              ? { t: resolvedAudio.episode.startSeconds }
              : {}),
          },
          person,
          audioEpisode: resolvedAudio.episode,
        };
      }
    }
    return {
      status: 'eligible',
      target: { kind: 'person', id: person.id },
      person,
    };
  }

  if (segments.length === 2 && segments[0] === 'place' && segments[1]) {
    const idOrSlug = safeDecodePathSegment(segments[1]);
    if (!idOrSlug) {
      return { status: 'ineligible' };
    }
    const place = await lookupActivePlaceForOg(entityStore, idOrSlug);
    if (!place) {
      return { status: 'ineligible' };
    }
    return {
      status: 'eligible',
      target: { kind: 'place', id: place.id },
      place,
    };
  }

  if (segments.length === 2 && segments[0] === 'stories' && segments[1]) {
    const slug = safeDecodePathSegment(segments[1]);
    if (!slug) {
      return { status: 'ineligible' };
    }
    const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
    const resolvedStory = await resolveSafeStoryForOg({
      slug,
      assetHandler: params.assetHandler,
      origin: params.origin ?? 'https://kinloom.local',
      entityStore,
      siteConfig,
      referenceYear: refYear,
    });
    if (resolvedStory.status === 'redacted') {
      return { status: 'living' };
    }
    if (resolvedStory.status !== 'ok') {
      return { status: 'ineligible' };
    }
    const audioParam = sanitizeOgQueryValue(searchParams?.get('audio'));
    if (audioParam) {
      const resolvedAudio = await resolveSafeAudioEpisodeForOg({
        audioParam,
        tParam: searchParams?.get('t'),
        entityStore,
        siteConfig,
        referenceYear: refYear,
      });
      if (resolvedAudio.status === 'redacted') {
        return { status: 'living' };
      }
      if (resolvedAudio.status === 'ok') {
        return {
          status: 'eligible',
          target: {
            kind: 'podcast',
            audio: resolvedAudio.episode.slug,
            ...(typeof resolvedAudio.episode.startSeconds === 'number'
              ? { t: resolvedAudio.episode.startSeconds }
              : {}),
          },
          story: resolvedStory.story,
          audioEpisode: resolvedAudio.episode,
        };
      }
    }
    return {
      status: 'eligible',
      target: { kind: 'story', slug: resolvedStory.story.slug },
      story: resolvedStory.story,
    };
  }

  if (segments.length === 2 && segments[0] === 'recipes' && segments[1]) {
    const slug = safeDecodePathSegment(segments[1]);
    if (!slug) {
      return { status: 'ineligible' };
    }
    const resolvedRecipe = await resolvePluginOgContentForRoute({
      kind: 'recipe',
      slug,
      entityStore,
      plugins: params.plugins,
      ports: params.ports,
      siteConfig,
      mode: params.mode ?? 'private',
      clock,
    });
    if (!resolvedRecipe) {
      return { status: 'ineligible' };
    }
    if (resolvedRecipe.attributedPersonRedacted) {
      return { status: 'living' };
    }
    let attributedPerson: RawPerson | null = resolvedRecipe.attributedPerson ?? null;
    if (!attributedPerson && resolvedRecipe.attributedPersonId) {
      attributedPerson = await lookupActivePersonForOg(entityStore, resolvedRecipe.attributedPersonId);
    }
    if (attributedPerson && isPersonLivingForOg(attributedPerson, siteConfig, clock)) {
      return { status: 'living' };
    }
    const itemParam = sanitizeOgQueryValue(searchParams?.get(LIGHTBOX_ITEM_QUERY_PARAM));
    if (itemParam) {
      const resolvedMedia = await resolveSafeMediaForOg({
        itemId: itemParam,
        calloutParam: searchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM),
        entityStore,
        siteConfig,
        clock,
        plugins: params.plugins,
        ports: params.ports,
        mode: params.mode,
      });
      if (resolvedMedia.status === 'redacted') {
        return { status: 'living' };
      }
      if (resolvedMedia.status === 'ok') {
        return {
          status: 'eligible',
          target: {
            kind: 'media',
            id: resolvedMedia.media.id,
            ...(resolvedMedia.calloutKey ? { callout: resolvedMedia.calloutKey } : {}),
          },
          media: resolvedMedia.media,
          mediaVignetteCandidates: resolvedMedia.vignetteCandidates,
        };
      }
    }
    const recipe: OgRecipeMetadataInput = {
      slug,
      title: resolvedRecipe.title,
      summary: resolvedRecipe.summary,
      attributedPersonName: resolvedRecipe.attributedPersonName,
      attributedPerson,
      attributedPersonRedacted: false,
      sourceEra: resolvedRecipe.sourceEra,
      course: resolvedRecipe.course,
    };
    return {
      status: 'eligible',
      target: { kind: 'recipe', slug },
      recipe,
      pluginRecipe: resolvedRecipe,
    };
  }

  return { status: 'ineligible' };
}
