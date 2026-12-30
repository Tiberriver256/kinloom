import {
  type AssetHandler,
  type BookOgFormat,
  type Clock,
  isOgPersonRedacted,
  type KinloomSiteConfig,
  type OgAudioEpisodeMetadataInput,
  type OgBookMetadataInput,
  type OgKinshipMetadataInput,
  type OgMediaMetadataInput,
  type OgReadingDocumentMetadataInput,
  type OgRecipeMetadataInput,
  type OgStoryMetadataInput,
  type Place,
  parseOgRouteTarget,
  type RawPerson,
  type RouteOgMetadata,
  resolveRouteOgMetadata,
} from '@kinloom/core';
import { hmacSignBase64Url, hmacVerifyBase64Url } from '../crypto.js';
import {
  lookupOgPersonEntity,
  lookupOgPlaceEntity,
  type OgEntityStore,
  resolvePluginOgContentForRoute,
  resolveSafeAudioEpisodeForOg,
  resolveSafeReadingDocumentForOg,
  resolveSafeStoryForOg,
  sanitizeOgAudioTimestamp,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
  sanitizeOgEvidenceTab,
  sanitizeOgQueryValue,
  sanitizeOgReadingPage,
  sanitizeOgReadingSourceId,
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

/**
 * Maps an eligible `ResolvedOgPreviewTarget` into route Open Graph metadata via
 * `resolveRouteOgMetadata`, omitting `referenceYear` when `undefined`.
 */
export function resolveOgMetadataFromPreviewTarget(params: {
  readonly resolved: Extract<ResolvedOgPreviewTarget, { readonly status: 'eligible' }>;
  readonly siteConfig: KinloomSiteConfig;
  readonly kinship?: OgKinshipMetadataInput | null | undefined;
  readonly referenceYear?: number | undefined;
}): RouteOgMetadata {
  const { resolved, siteConfig, kinship, referenceYear } = params;
  return resolveRouteOgMetadata({
    siteConfig,
    route: resolved.target,
    person: resolved.person ?? null,
    place: resolved.place ?? null,
    focusPerson: resolved.focusPerson ?? null,
    anchorPerson: resolved.anchorPerson ?? null,
    fromPerson: resolved.fromPerson ?? null,
    toPerson: resolved.toPerson ?? null,
    kinship: kinship !== undefined ? kinship : (resolved.kinship ?? null),
    story: resolved.story ?? null,
    recipe: resolved.recipe ?? null,
    media: resolved.media ?? null,
    audioEpisode: resolved.audioEpisode ?? null,
    readingDocument: resolved.readingDocument ?? null,
    book: resolved.book ?? null,
    ...(referenceYear !== undefined ? { referenceYear } : {}),
  });
}

/**
 * Resolves route Open Graph metadata for a verified OG preview target, computing
 * `resolveKinshipOgSummary` only when the verified target is an eligible kinship
 * route with both `fromPerson` and `toPerson` resolved.
 */
export async function resolveVerifiedOgPreviewMetadata(params: {
  readonly resolved: Extract<ResolvedOgPreviewTarget, { readonly status: 'eligible' }>;
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear?: number | undefined;
}): Promise<RouteOgMetadata> {
  const { resolved, entityStore, siteConfig, referenceYear } = params;
  const kinship =
    resolved.target.kind === 'kinship' && resolved.fromPerson && resolved.toPerson
      ? await resolveKinshipOgSummary({
          fromPerson: resolved.fromPerson,
          toPerson: resolved.toPerson,
          entityStore,
          siteConfig,
          refYear: referenceYear,
        })
      : (resolved.kinship ?? null);
  return resolveOgMetadataFromPreviewTarget({
    resolved,
    siteConfig,
    kinship,
    referenceYear,
  });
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
  const parsed = parseOgRouteTarget(params.pathname, searchParams ?? new URLSearchParams(), {
    siteConfig,
    strict: true,
    allowLegacyStoryPrefix: false,
  });
  if (!parsed || parsed.descriptor.kind === 'site') {
    return { status: 'ineligible' };
  }
  const { descriptor } = parsed;

  if (descriptor.kind === 'tree') {
    const { surface, anchor: anchorParam, focus: focusParam, branch } = descriptor;
    const [lookedUpFocus, lookedUpAnchor] = await Promise.all([
      focusParam ? lookupOgPersonEntity(entityStore, focusParam) : Promise.resolve(null),
      anchorParam ? lookupOgPersonEntity(entityStore, anchorParam) : Promise.resolve(null),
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

  if (descriptor.kind === 'map') {
    const { person: personParam, place: placeParam, era, year } = descriptor;
    const [mapPerson, mapPlace] = await Promise.all([
      personParam ? lookupOgPersonEntity(entityStore, personParam) : Promise.resolve(null),
      placeParam ? lookupOgPlaceEntity(entityStore, placeParam) : Promise.resolve(null),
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

  if (descriptor.kind === 'kinship') {
    const { from: fromParam, to: toParam } = descriptor;
    const [fromPerson, toPerson] = await Promise.all([
      fromParam ? lookupOgPersonEntity(entityStore, fromParam) : Promise.resolve(null),
      toParam ? lookupOgPersonEntity(entityStore, toParam) : Promise.resolve(null),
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

  if (descriptor.kind === 'time') {
    const { year, era } = descriptor;
    return {
      status: 'eligible',
      target: {
        kind: 'time',
        ...(year ? { year } : {}),
        ...(era ? { era } : {}),
      },
    };
  }

  if (descriptor.kind === 'evidence') {
    if (parsed.matchedPrefix === 'evidence' && descriptor.read) {
      return resolveEvidenceReadingPreviewTarget({
        rawSourceId: descriptor.read,
        searchParams,
        entityStore,
        siteConfig,
        clock,
        assetHandler: params.assetHandler,
        origin: params.origin,
      });
    }
    if (descriptor.item) {
      const resolvedMedia = await resolveSafeMediaForOg({
        itemId: descriptor.item,
        calloutParam: descriptor.callout,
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

    return {
      status: 'eligible',
      target: {
        kind: 'evidence',
        ...(descriptor.tab ? { tab: descriptor.tab } : {}),
      },
    };
  }

  if (descriptor.kind === 'stories') {
    return { status: 'eligible', target: { kind: 'stories' } };
  }
  if (descriptor.kind === 'recipes') {
    return { status: 'eligible', target: { kind: 'recipes' } };
  }
  if (descriptor.kind === 'books') {
    const format = descriptor.format;
    let volume = descriptor.volume;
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
  if (descriptor.kind === 'podcast') {
    if (descriptor.audio) {
      const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
      const resolvedAudio = await resolveSafeAudioEpisodeForOg({
        audioParam: descriptor.audio,
        tParam: descriptor.t !== undefined ? String(descriptor.t) : searchParams?.get('t'),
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
  if (descriptor.kind === 'places') {
    return { status: 'eligible', target: { kind: 'places' } };
  }

  if (descriptor.kind === 'media' && descriptor.id) {
    const resolvedMedia = await resolveSafeMediaForOg({
      itemId: descriptor.id,
      calloutParam: descriptor.callout,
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

  if (descriptor.kind === 'person' && descriptor.id) {
    const person = await lookupOgPersonEntity(entityStore, descriptor.id);
    if (!person) {
      return { status: 'ineligible' };
    }
    if (isPersonLivingForOg(person, siteConfig, clock)) {
      return { status: 'living' };
    }
    if (descriptor.item) {
      const resolvedMedia = await resolveSafeMediaForOg({
        itemId: descriptor.item,
        calloutParam: descriptor.callout,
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
    if (descriptor.audio) {
      const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
      const resolvedAudio = await resolveSafeAudioEpisodeForOg({
        audioParam: descriptor.audio,
        tParam: descriptor.t !== undefined ? String(descriptor.t) : searchParams?.get('t'),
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

  if (descriptor.kind === 'place' && descriptor.id) {
    const place = await lookupOgPlaceEntity(entityStore, descriptor.id);
    if (!place) {
      return { status: 'ineligible' };
    }
    return {
      status: 'eligible',
      target: { kind: 'place', id: place.id },
      place,
    };
  }

  if (descriptor.kind === 'story' && descriptor.slug) {
    const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
    const resolvedStory = await resolveSafeStoryForOg({
      slug: descriptor.slug,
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
    if (descriptor.audio) {
      const resolvedAudio = await resolveSafeAudioEpisodeForOg({
        audioParam: descriptor.audio,
        tParam: descriptor.t !== undefined ? String(descriptor.t) : searchParams?.get('t'),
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

  if (descriptor.kind === 'recipe' && descriptor.slug) {
    const slug = descriptor.slug;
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
      attributedPerson = await lookupOgPersonEntity(entityStore, resolvedRecipe.attributedPersonId);
    }
    if (attributedPerson && isPersonLivingForOg(attributedPerson, siteConfig, clock)) {
      return { status: 'living' };
    }
    if (descriptor.item) {
      const resolvedMedia = await resolveSafeMediaForOg({
        itemId: descriptor.item,
        calloutParam: descriptor.callout,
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
