import {
  type Clock,
  type EntityReadStore,
  edtfYear,
  isPersonLivingPublic,
  type KinloomSiteConfig,
  type Place,
  parseEntityPayload,
  type RawPerson,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import { hmacSignBase64Url, hmacVerifyBase64Url } from '../crypto.js';

export const OG_PREVIEW_QUERY_PARAM = 'og' as const;

const OG_PREVIEW_KEY_VERSION = 'v1' as const;
const OG_PREVIEW_HMAC_PREFIX = 'kinloom:og-preview:v1:';
const OG_PREVIEW_KEY_RE = /^v1\.[A-Za-z0-9_-]{43}$/;

export type OgPreviewTarget =
  | { readonly kind: 'person'; readonly id: string }
  | { readonly kind: 'place'; readonly id: string }
  | { readonly kind: 'tree' }
  | { readonly kind: 'map' }
  | { readonly kind: 'kinship' };

export type ResolvedOgPreviewTarget =
  | {
      readonly status: 'eligible';
      readonly target: OgPreviewTarget;
      readonly person?: RawPerson;
      readonly place?: Place;
    }
  | { readonly status: 'living' }
  | { readonly status: 'ineligible' };

export function isWellFormedOgPreviewKey(raw: string | null | undefined): raw is string {
  return typeof raw === 'string' && OG_PREVIEW_KEY_RE.test(raw);
}

export function serializeOgPreviewTarget(target: OgPreviewTarget): string {
  switch (target.kind) {
    case 'person':
      return `person:${target.id.trim()}`;
    case 'place':
      return `place:${target.id.trim()}`;
    case 'tree':
      return 'tree';
    case 'map':
      return 'map';
    case 'kinship':
      return 'kinship';
  }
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
  person: Pick<RawPerson, 'is_living' | 'birth_edtf' | 'death_edtf'>,
  siteConfig: KinloomSiteConfig,
  clock?: Clock | undefined
): boolean {
  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
  return isPersonLivingPublic({
    explicitLiving: person.is_living,
    hasDeathOrBurial: Boolean(person.death_edtf?.trim()),
    birthYear: edtfYear(person.birth_edtf),
    earliestEventYear: null,
    referenceYear: refYear ?? 0,
    livingCutoffYears: siteConfig.privacy.livingCutoffYears,
  });
}

function safeDecodePathSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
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
 * Resolves a route pathname to a canonical non-site OG preview target and enforces
 * fail-closed living-person refusal.
 */
export async function resolveOgPreviewTargetForPath(params: {
  readonly pathname: string;
  readonly entityStore: Pick<EntityReadStore, 'getEntity'> &
    Partial<Pick<EntityReadStore, 'getEntityBySlug'>>;
  readonly siteConfig: KinloomSiteConfig;
  readonly clock?: Clock | undefined;
}): Promise<ResolvedOgPreviewTarget> {
  let clean = params.pathname;
  if (clean.length > 1) {
    let end = clean.length;
    while (end > 1 && clean.charCodeAt(end - 1) === 47) {
      end -= 1;
    }
    clean = clean.slice(0, end);
  }

  if (clean === '/tree') {
    return { status: 'eligible', target: { kind: 'tree' } };
  }
  if (clean === '/map') {
    return { status: 'eligible', target: { kind: 'map' } };
  }
  if (clean === '/kinship') {
    return { status: 'eligible', target: { kind: 'kinship' } };
  }

  const segments = clean.split('/').filter(Boolean);
  if (segments.length === 2 && segments[0] === 'person' && segments[1]) {
    const person = await lookupActivePersonForOg(params.entityStore, safeDecodePathSegment(segments[1]));
    if (!person) {
      return { status: 'ineligible' };
    }
    if (isPersonLivingForOg(person, params.siteConfig, params.clock)) {
      return { status: 'living' };
    }
    return {
      status: 'eligible',
      target: { kind: 'person', id: person.id },
      person,
    };
  }

  if (segments.length === 2 && segments[0] === 'place' && segments[1]) {
    const place = await lookupActivePlaceForOg(params.entityStore, safeDecodePathSegment(segments[1]));
    if (!place) {
      return { status: 'ineligible' };
    }
    return {
      status: 'eligible',
      target: { kind: 'place', id: place.id },
      place,
    };
  }

  return { status: 'ineligible' };
}
