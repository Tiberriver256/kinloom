import {
  type CallerPrincipal,
  type Clock,
  type EntityReadStore,
  escapeXml,
  KINLOOM_OG_DIMENSIONS,
  type KinloomSiteConfig,
  type OgRouteDescriptor,
  type Place,
  parseEntityPayload,
  type RawPerson,
  type RouteOgMetadata,
  resolveBrandSpec,
  resolveRouteOgMetadata,
  storedRecordToEntityPayload,
} from '@kinloom/core';

const HEAD_SECTION_PATTERN = /(<head\b[^>]*>)([\s\S]*?)(<\/head\s*>)/i;
const TITLE_TAG_PATTERN = /[ \t]*<title\b[^>]*>[\s\S]*?<\/title\s*>[ \t]*\r?\n?/gi;
const OG_OR_TWITTER_OR_DESC_META_PATTERN =
  /[ \t]*<meta\b(?=[^>]*\b(?:property\s*=\s*["']og:[^"']*["']|name\s*=\s*["'](?:twitter:[^"']*|description)["']))[^>]*\/?>[ \t]*\r?\n?/gi;

export function hasPrivateArchiveViewerAccess(principal: CallerPrincipal): boolean {
  if (principal.kind === 'user' || principal.kind === 'invite_viewer') {
    return true;
  }
  if (principal.kind === 'agent') {
    return principal.scope === 'write_batch' || principal.scope === 'read_backup';
  }
  return false;
}

function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function parseOgHtmlRoute(pathname: string): OgRouteDescriptor | null {
  let clean = pathname;
  if (clean.length > 1) {
    let end = clean.length;
    while (end > 1 && clean.charCodeAt(end - 1) === 47) {
      end -= 1;
    }
    clean = clean.slice(0, end);
  }

  if (clean === '/' || clean === '') {
    return { kind: 'site' };
  }
  if (clean === '/tree') {
    return { kind: 'tree' };
  }
  if (clean === '/map') {
    return { kind: 'map' };
  }
  if (clean === '/kinship') {
    return { kind: 'kinship' };
  }

  const segments = clean.split('/').filter(Boolean);
  if (segments.length === 2 && segments[0] === 'person' && segments[1]) {
    return { kind: 'person', id: safeDecodeSegment(segments[1]) };
  }
  if (segments.length === 2 && segments[0] === 'place' && segments[1]) {
    return { kind: 'place', id: safeDecodeSegment(segments[1]) };
  }

  return null;
}

export function renderRouteOgHeadTags(params: {
  readonly metadata: RouteOgMetadata;
  readonly siteName: string;
  readonly canonicalUrl: string;
  readonly absoluteImageUrl: string;
}): string {
  const { metadata, siteName, canonicalUrl, absoluteImageUrl } = params;
  const title = escapeXml(metadata.title);
  const description = escapeXml(metadata.description);
  const escapedSiteName = escapeXml(siteName);
  const escapedUrl = escapeXml(canonicalUrl);
  const escapedImage = escapeXml(absoluteImageUrl);
  const escapedAlt = escapeXml(metadata.imageAlt);

  return [
    `    <title>${title}</title>`,
    `    <meta name="description" content="${description}" />`,
    `    <meta property="og:site_name" content="${escapedSiteName}" />`,
    `    <meta property="og:title" content="${title}" />`,
    `    <meta property="og:description" content="${description}" />`,
    `    <meta property="og:type" content="${metadata.ogType}" />`,
    `    <meta property="og:url" content="${escapedUrl}" />`,
    `    <meta property="og:image" content="${escapedImage}" />`,
    `    <meta property="og:image:type" content="image/png" />`,
    `    <meta property="og:image:width" content="${KINLOOM_OG_DIMENSIONS.width}" />`,
    `    <meta property="og:image:height" content="${KINLOOM_OG_DIMENSIONS.height}" />`,
    `    <meta property="og:image:alt" content="${escapedAlt}" />`,
    `    <meta name="twitter:card" content="summary_large_image" />`,
    `    <meta name="twitter:title" content="${title}" />`,
    `    <meta name="twitter:description" content="${description}" />`,
    `    <meta name="twitter:image" content="${escapedImage}" />`,
    `    <meta name="twitter:image:alt" content="${escapedAlt}" />`,
  ].join('\n');
}

export function rewriteHtmlHeadWithOgTags(html: string, headTagsBlock: string): string {
  const match = HEAD_SECTION_PATTERN.exec(html);
  if (!match || match.index === undefined) {
    return html;
  }
  const openTag = match[1] ?? '';
  const innerHead = match[2] ?? '';
  const closeTag = match[3] ?? '';

  const stripped = innerHead
    .replace(TITLE_TAG_PATTERN, '')
    .replace(OG_OR_TWITTER_OR_DESC_META_PATTERN, '')
    .replace(/\s+$/, '');

  const updatedHead = `${openTag}${stripped}\n${headTagsBlock}\n  ${closeTag}`;
  return `${html.slice(0, match.index)}${updatedHead}${html.slice(match.index + match[0].length)}`;
}

async function lookupPersonEntity(
  entityStore: Pick<EntityReadStore, 'getEntity' | 'getEntityBySlug'>,
  idOrSlug: string
): Promise<RawPerson | null> {
  const byId = await entityStore.getEntity('person', idOrSlug);
  if (byId && !byId.deleted_at) {
    return parseEntityPayload('person', storedRecordToEntityPayload(byId));
  }
  if (entityStore.getEntityBySlug) {
    const bySlug = await entityStore.getEntityBySlug('person', idOrSlug);
    if (bySlug && !bySlug.deleted_at) {
      return parseEntityPayload('person', bySlug.data);
    }
  }
  return null;
}

async function lookupPlaceEntity(
  entityStore: Pick<EntityReadStore, 'getEntity' | 'getEntityBySlug'>,
  idOrSlug: string
): Promise<Place | null> {
  const byId = await entityStore.getEntity('place', idOrSlug);
  if (byId && !byId.deleted_at) {
    return parseEntityPayload('place', storedRecordToEntityPayload(byId));
  }
  if (entityStore.getEntityBySlug) {
    const bySlug = await entityStore.getEntityBySlug('place', idOrSlug);
    if (bySlug && !bySlug.deleted_at) {
      return parseEntityPayload('place', bySlug.data);
    }
  }
  return null;
}

export function toAbsoluteOriginUrl(origin: string, pathOrUrl: string): string {
  const trimmed = pathOrUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${origin}${normalizedPath}`;
}

export async function resolveRouteHeadTagsBlock(params: {
  readonly url: URL;
  readonly mode: 'private' | 'public';
  readonly principal: CallerPrincipal;
  readonly siteConfig: KinloomSiteConfig;
  readonly entityStore: Pick<EntityReadStore, 'getEntity' | 'getEntityBySlug'>;
  readonly clock?: Clock | undefined;
}): Promise<string | null> {
  const { url, mode, principal, siteConfig, entityStore, clock } = params;
  const route = parseOgHtmlRoute(url.pathname);
  if (!route) {
    return null;
  }

  const spec = resolveBrandSpec(siteConfig);
  const canReadEntities = mode === 'public' || hasPrivateArchiveViewerAccess(principal);

  if (!canReadEntities) {
    const genericMeta = resolveRouteOgMetadata({
      siteConfig,
      route: { kind: 'site' },
    });
    return renderRouteOgHeadTags({
      metadata: genericMeta,
      siteName: spec.siteName,
      canonicalUrl: `${url.origin}${url.pathname}`,
      absoluteImageUrl: toAbsoluteOriginUrl(url.origin, genericMeta.imagePath),
    });
  }

  let person: RawPerson | null = null;
  let place: Place | null = null;

  if (route.kind === 'person' && route.id) {
    person = await lookupPersonEntity(entityStore, route.id);
  } else if (route.kind === 'place' && route.id) {
    place = await lookupPlaceEntity(entityStore, route.id);
  }

  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
  const metadata = resolveRouteOgMetadata({
    siteConfig,
    route,
    person,
    place,
    ...(refYear !== undefined ? { referenceYear: refYear } : {}),
  });

  return renderRouteOgHeadTags({
    metadata,
    siteName: spec.siteName,
    canonicalUrl: `${url.origin}${url.pathname}`,
    absoluteImageUrl: toAbsoluteOriginUrl(url.origin, metadata.imagePath),
  });
}
