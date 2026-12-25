import {
  type AssetHandler,
  type BookOgFormat,
  type Clock,
  type EntityReadStore,
  type InviteRecord,
  isInviteActive,
  isOgPersonRedacted,
  type KinloomSiteConfig,
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  LIGHTBOX_ITEM_QUERY_PARAM,
  type OgBookMetadataInput,
  type OgKinshipMetadataInput,
  type OgMediaMetadataInput,
  type OgReadingDocumentMetadataInput,
  type OgRecipeMetadataInput,
  type OgStoryMetadataInput,
  type Place,
  parseEntityPayload,
  type RawPerson,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import { hmacSignBase64Url, hmacVerifyBase64Url, sha256Hex } from '../crypto.js';
import {
  type OgEntityStore,
  resolvePluginOgContentForRoute,
  resolveSafeReadingDocumentForOg,
  resolveSafeStoryForOg,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
  sanitizeOgBranchValue,
  sanitizeOgEraValue,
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
export const DEFAULT_MEMBER_OG_PREVIEW_KEY_TTL_SECONDS = 7 * 24 * 60 * 60;
export const DEFAULT_INVITE_OG_PREVIEW_KEY_TTL_SECONDS = 24 * 60 * 60;

const OG_PREVIEW_KEY_VERSION = 'v2' as const;
const OG_PREVIEW_HMAC_PREFIX = 'kinloom:og-preview:v2:';
const OG_PREVIEW_INVITE_HASH_PREFIX_LENGTH = 16;
const OG_PREVIEW_KEY_RE =
  /^v2\.([1-9]\d{0,14})\.(inv_[0-9a-f]{16}|usr_(?:0|[1-9]\d{0,9}))\.([A-Za-z0-9_-]{43})$/;

export type OgPreviewKeyScope =
  | { readonly kind: 'user'; readonly revocationEpoch?: number | undefined }
  | { readonly kind: 'invite'; readonly inviteToken: string };

export type ParsedOgPreviewKeyScope =
  | { readonly kind: 'user'; readonly revocationEpoch: number }
  | { readonly kind: 'invite'; readonly inviteHashPrefix: string };

export interface ParsedOgPreviewKey {
  readonly version: 'v2';
  readonly expiresAtUnix: number;
  readonly scopeTag: string;
  readonly scope: ParsedOgPreviewKeyScope;
  readonly signature: string;
}

export interface SignOgPreviewKeyOptions {
  readonly clock?: Clock | undefined;
  readonly ttlSeconds?: number | undefined;
  readonly scope?: OgPreviewKeyScope | undefined;
  readonly maxExpiresAtUnix?: number | undefined;
}

export type OgPreviewTarget =
  | { readonly kind: 'person'; readonly id: string }
  | { readonly kind: 'place'; readonly id: string }
  | {
      readonly kind: 'tree';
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
  | { readonly kind: 'podcast' }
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
      readonly fromPerson?: RawPerson;
      readonly toPerson?: RawPerson;
      readonly kinship?: OgKinshipMetadataInput;
      readonly story?: OgStoryMetadataInput;
      readonly recipe?: OgRecipeMetadataInput;
      readonly pluginRecipe?: ResolvedPluginOgContent;
      readonly media?: OgMediaMetadataInput;
      readonly mediaVignetteCandidates?: readonly string[];
      readonly readingDocument?: OgReadingDocumentMetadataInput;
      readonly book?: OgBookMetadataInput;
      readonly pluginBook?: ResolvedPluginOgContent;
    }
  | { readonly status: 'living' }
  | { readonly status: 'ineligible' };

export async function computeInviteOgScopeHashPrefix(inviteToken: string): Promise<string> {
  const digest = await sha256Hex(inviteToken.trim());
  return digest.slice(0, OG_PREVIEW_INVITE_HASH_PREFIX_LENGTH);
}

export function parseOgPreviewKey(raw: string | null | undefined): ParsedOgPreviewKey | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const match = OG_PREVIEW_KEY_RE.exec(raw);
  if (!match) {
    return null;
  }
  const [, rawExp, scopeTag, signature] = match;
  if (!rawExp || !scopeTag || !signature) {
    return null;
  }
  const expiresAtUnix = Number(rawExp);
  if (!Number.isSafeInteger(expiresAtUnix) || expiresAtUnix <= 0) {
    return null;
  }
  let scope: ParsedOgPreviewKeyScope;
  if (scopeTag.startsWith('inv_')) {
    scope = { kind: 'invite', inviteHashPrefix: scopeTag.slice(4) };
  } else if (scopeTag.startsWith('usr_')) {
    const revocationEpoch = Number(scopeTag.slice(4));
    if (!Number.isSafeInteger(revocationEpoch) || revocationEpoch < 0) {
      return null;
    }
    scope = { kind: 'user', revocationEpoch };
  } else {
    return null;
  }
  return {
    version: OG_PREVIEW_KEY_VERSION,
    expiresAtUnix,
    scopeTag,
    scope,
    signature,
  };
}

export function isWellFormedOgPreviewKey(raw: string | null | undefined): raw is string {
  return parseOgPreviewKey(raw) !== null;
}

function extractCanonicalTargetQueryEntries(target: OgPreviewTarget): Array<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];
  const push = (key: string, value: string | undefined): void => {
    if (value) {
      entries.push([key, value]);
    }
  };

  if (target.kind === 'tree') {
    push('branch', sanitizeOgQueryValue(target.branch));
    push('focus', sanitizeOgQueryValue(target.focus));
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

function buildHmacPayload(params: {
  readonly target: OgPreviewTarget;
  readonly expiresAtUnix: number;
  readonly scope: ParsedOgPreviewKeyScope;
}): string {
  const scopePayload =
    params.scope.kind === 'invite'
      ? `inv:${params.scope.inviteHashPrefix}`
      : `usr:${params.scope.revocationEpoch}`;
  return `${OG_PREVIEW_HMAC_PREFIX}${params.expiresAtUnix}:${scopePayload}:${serializeOgPreviewTarget(params.target)}`;
}

function normalizeRevocationEpoch(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return 0;
  }
  return Math.max(0, Math.floor(raw));
}

/**
 * Signs a domain-separated, target-bound, expiring HMAC-SHA256 OG preview key
 * (`v2.<exp_unix>.<scope_tag>.<base64url>`).
 * Grants access only to the matching entity or view OG HTML metadata and OG PNG card
 * until `exp_unix` and while the bound invite or archive revocation epoch remains valid.
 */
export async function signOgPreviewKey(
  target: OgPreviewTarget,
  secret: string,
  options?: SignOgPreviewKeyOptions | undefined
): Promise<string> {
  const nowSec = Math.floor((options?.clock ? options.clock.now().getTime() : Date.now()) / 1000);
  const scopeInput = options?.scope ?? { kind: 'user', revocationEpoch: 0 };
  const defaultTtl =
    scopeInput.kind === 'invite'
      ? DEFAULT_INVITE_OG_PREVIEW_KEY_TTL_SECONDS
      : DEFAULT_MEMBER_OG_PREVIEW_KEY_TTL_SECONDS;
  const rawTtl = options?.ttlSeconds ?? defaultTtl;
  const ttlSec = Number.isFinite(rawTtl) ? Math.floor(rawTtl) : defaultTtl;
  let expiresAtUnix = nowSec + ttlSec;
  if (options?.maxExpiresAtUnix !== undefined && Number.isFinite(options.maxExpiresAtUnix)) {
    expiresAtUnix = Math.min(expiresAtUnix, Math.floor(options.maxExpiresAtUnix));
  }
  if (!Number.isSafeInteger(expiresAtUnix) || expiresAtUnix <= 0) {
    throw new RangeError('OG preview key expiration timestamp must be a positive safe integer.');
  }

  let parsedScope: ParsedOgPreviewKeyScope;
  let scopeTag: string;
  if (scopeInput.kind === 'invite') {
    const inviteHashPrefix = await computeInviteOgScopeHashPrefix(scopeInput.inviteToken);
    parsedScope = { kind: 'invite', inviteHashPrefix };
    scopeTag = `inv_${inviteHashPrefix}`;
  } else {
    const revocationEpoch = normalizeRevocationEpoch(scopeInput.revocationEpoch);
    parsedScope = { kind: 'user', revocationEpoch };
    scopeTag = `usr_${revocationEpoch}`;
  }

  const sig = await hmacSignBase64Url(
    secret,
    buildHmacPayload({ target, expiresAtUnix, scope: parsedScope })
  );
  return `${OG_PREVIEW_KEY_VERSION}.${expiresAtUnix}.${scopeTag}.${sig}`;
}

/**
 * Creates a live invite-revocation checker for `inv_<hash_prefix>` OG preview keys.
 */
export function createInviteHashActiveChecker(params: {
  readonly listInvites: () => Promise<readonly InviteRecord[]>;
  readonly clock?: Clock | undefined;
  readonly previewInvite?: ((token: string) => Promise<{ readonly status: string }>) | undefined;
}): (inviteHashPrefix: string) => Promise<boolean> {
  return async (inviteHashPrefix: string): Promise<boolean> => {
    const nowIso = params.clock ? params.clock.nowIso() : new Date().toISOString();
    const invites = await params.listInvites();
    for (const invite of invites) {
      if (!isInviteActive(invite, nowIso)) {
        continue;
      }
      const prefix = await computeInviteOgScopeHashPrefix(invite.token);
      if (prefix !== inviteHashPrefix) {
        continue;
      }
      if (params.previewInvite) {
        const preview = await params.previewInvite(invite.token);
        return preview.status === 'active';
      }
      return true;
    }
    return false;
  };
}

/**
 * Constant-time WebCrypto HMAC-SHA256 verification for a `v2` OG preview key, enforcing
 * expiration, archive revocation epoch, optional live invite-revocation checks, and
 * zero-downtime secret rotation via optional `previousSessionSecret`.
 * Legacy non-expiring `v1` keys are unconditionally rejected.
 */
export async function verifyOgPreviewKey(params: {
  readonly key: string | null | undefined;
  readonly target: OgPreviewTarget;
  readonly sessionSecret: string;
  readonly previousSessionSecret?: string | undefined;
  readonly clock?: Clock | undefined;
  readonly minRevocationEpoch?: number | undefined;
  readonly isInviteActive?: ((inviteHashPrefix: string) => Promise<boolean> | boolean) | undefined;
}): Promise<boolean> {
  const parsed = parseOgPreviewKey(params.key);
  if (!parsed) {
    return false;
  }

  const nowSec = Math.floor((params.clock ? params.clock.now().getTime() : Date.now()) / 1000);
  if (parsed.expiresAtUnix <= nowSec) {
    return false;
  }

  const minEpoch = normalizeRevocationEpoch(params.minRevocationEpoch);
  if (parsed.scope.kind === 'user' && parsed.scope.revocationEpoch < minEpoch) {
    return false;
  }

  const payload = buildHmacPayload({
    target: params.target,
    expiresAtUnix: parsed.expiresAtUnix,
    scope: parsed.scope,
  });
  let sigValid = await hmacVerifyBase64Url(params.sessionSecret, payload, parsed.signature);
  if (!sigValid && params.previousSessionSecret && params.previousSessionSecret.length > 0) {
    sigValid = await hmacVerifyBase64Url(params.previousSessionSecret, payload, parsed.signature);
  }
  if (!sigValid) {
    return false;
  }

  if (parsed.scope.kind === 'invite') {
    if (!params.isInviteActive) {
      return false;
    }
    return Boolean(await params.isInviteActive(parsed.scope.inviteHashPrefix));
  }

  return true;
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
    const focusParam = sanitizeOgQueryValue(searchParams?.get('focus'));
    const branch = sanitizeOgBranchValue(searchParams?.get('branch'), siteConfig);
    let focusPerson: RawPerson | undefined;
    if (focusParam) {
      const lookedUp = await lookupActivePersonForOg(entityStore, focusParam);
      if (lookedUp) {
        if (isPersonLivingForOg(lookedUp, siteConfig, clock)) {
          return { status: 'living' };
        }
        focusPerson = lookedUp;
      }
    }
    return {
      status: 'eligible',
      target: {
        kind: 'tree',
        ...(focusPerson ? { focus: focusPerson.id } : {}),
        ...(branch ? { branch } : {}),
      },
      ...(focusPerson ? { focusPerson } : {}),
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
      const readId = sanitizeOgReadingSourceId(rawRead);
      if (!readId) {
        return { status: 'ineligible' };
      }
      const rawPage = searchParams?.get('page');
      const requestedPage =
        rawPage !== null && rawPage !== undefined && rawPage.trim().length > 0
          ? sanitizeOgReadingPage(rawPage)
          : undefined;
      if (
        rawPage !== null &&
        rawPage !== undefined &&
        rawPage.trim().length > 0 &&
        requestedPage === undefined
      ) {
        return { status: 'ineligible' };
      }
      const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
      const resolvedReading = await resolveSafeReadingDocumentForOg({
        sourceId: readId,
        page: requestedPage,
        assetHandler: params.assetHandler,
        origin: params.origin ?? 'https://kinloom.local',
        entityStore,
        siteConfig,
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
    return { status: 'eligible', target: { kind: 'podcast' } };
  }
  if (clean === '/places') {
    return { status: 'eligible', target: { kind: 'places' } };
  }

  const segments = clean.slice(1).split('/');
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
