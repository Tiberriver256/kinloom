import {
  buildCanonicalRouteUrl,
  buildRouteJsonLd,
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
  renderJsonLdScriptTag,
  resolveBrandSpec,
  resolveRouteOgMetadata,
  resolveSeoCanonicalOrigin,
  storedRecordToEntityPayload,
} from '@kinloom/core';

function isHtmlWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function isTagBoundary(char: string | undefined): boolean {
  return char === undefined || char === '>' || char === '/' || isHtmlWhitespace(char.charCodeAt(0));
}

function findClosingTag(
  lower: string,
  tagName: string,
  fromIndex: number
): { start: number; end: number } | null {
  const prefix = `</${tagName}`;
  let pos = fromIndex;
  while (pos < lower.length) {
    const idx = lower.indexOf(prefix, pos);
    if (idx === -1) {
      return null;
    }
    let j = idx + prefix.length;
    while (j < lower.length && isHtmlWhitespace(lower.charCodeAt(j))) {
      j += 1;
    }
    if (lower[j] === '>') {
      return { start: idx, end: j + 1 };
    }
    pos = idx + prefix.length;
  }
  return null;
}

function findHeadSection(
  html: string
): { start: number; openEnd: number; closeStart: number; end: number } | null {
  const lower = html.toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const openStart = lower.indexOf('<head', pos);
    if (openStart === -1) {
      return null;
    }
    if (!isTagBoundary(lower[openStart + 5])) {
      pos = openStart + 5;
      continue;
    }
    const openGt = lower.indexOf('>', openStart + 5);
    if (openGt === -1) {
      return null;
    }
    const closing = findClosingTag(lower, 'head', openGt + 1);
    if (!closing) {
      return null;
    }
    return { start: openStart, openEnd: openGt + 1, closeStart: closing.start, end: closing.end };
  }
  return null;
}

function parseTagAttributesLower(tagLower: string, startOffset: number): Map<string, string> {
  const attrs = new Map<string, string>();
  let i = startOffset;
  const len = tagLower.length;
  while (i < len) {
    while (
      i < len &&
      (isHtmlWhitespace(tagLower.charCodeAt(i)) || tagLower[i] === '/' || tagLower[i] === '>')
    ) {
      i += 1;
    }
    const nameStart = i;
    while (
      i < len &&
      !isHtmlWhitespace(tagLower.charCodeAt(i)) &&
      tagLower[i] !== '=' &&
      tagLower[i] !== '>' &&
      tagLower[i] !== '/'
    ) {
      i += 1;
    }
    const attrName = tagLower.slice(nameStart, i);
    while (i < len && isHtmlWhitespace(tagLower.charCodeAt(i))) {
      i += 1;
    }
    if (tagLower[i] !== '=') {
      if (attrName) {
        attrs.set(attrName, '');
      }
      continue;
    }
    i += 1;
    while (i < len && isHtmlWhitespace(tagLower.charCodeAt(i))) {
      i += 1;
    }
    let attrValue = '';
    const quote = tagLower[i];
    if (quote === '"' || quote === "'") {
      const valStart = i + 1;
      const valEnd = tagLower.indexOf(quote, valStart);
      if (valEnd === -1) {
        break;
      }
      attrValue = tagLower.slice(valStart, valEnd);
      i = valEnd + 1;
    } else {
      const valStart = i;
      while (
        i < len &&
        !isHtmlWhitespace(tagLower.charCodeAt(i)) &&
        tagLower[i] !== '>' &&
        tagLower[i] !== '/'
      ) {
        i += 1;
      }
      attrValue = tagLower.slice(valStart, i);
    }
    if (attrName) {
      attrs.set(attrName, attrValue);
    }
  }
  return attrs;
}

function isOgOrTwitterOrDescMetaTag(tagLower: string): boolean {
  const attrs = parseTagAttributesLower(tagLower, 5);
  const property = attrs.get('property');
  if (property?.startsWith('og:')) {
    return true;
  }
  const name = attrs.get('name');
  return name === 'description' || Boolean(name?.startsWith('twitter:'));
}

function isCanonicalLinkTag(tagLower: string): boolean {
  const attrs = parseTagAttributesLower(tagLower, 5);
  const rel = attrs.get('rel');
  if (!rel) {
    return false;
  }
  return rel.trim().split(/\s+/).includes('canonical');
}

function isJsonLdScriptTag(tagLower: string): boolean {
  const attrs = parseTagAttributesLower(tagLower, 7);
  const typeAttr = attrs.get('type');
  if (!typeAttr) {
    return false;
  }
  const mime = typeAttr.split(';', 1)[0]?.trim() ?? '';
  return mime === 'application/ld+json';
}

function stripExistingOgAndTitleTags(innerHead: string): string {
  const lower = innerHead.toLowerCase();
  const out: string[] = [];
  let cursor = 0;
  let search = 0;
  let noMoreClosingTitle = false;
  let noMoreClosingScript = false;

  while (search < innerHead.length) {
    const lt = lower.indexOf('<', search);
    if (lt === -1) {
      break;
    }

    let removeEnd = -1;
    if (!noMoreClosingTitle && lower.startsWith('<title', lt) && isTagBoundary(lower[lt + 6])) {
      const openGt = lower.indexOf('>', lt + 6);
      if (openGt === -1) {
        search = lt + 6;
        continue;
      }
      const closing = findClosingTag(lower, 'title', openGt + 1);
      if (!closing) {
        noMoreClosingTitle = true;
        search = openGt + 1;
        continue;
      }
      removeEnd = closing.end;
    } else if (lower.startsWith('<meta', lt) && isTagBoundary(lower[lt + 5])) {
      const tagGt = lower.indexOf('>', lt + 5);
      if (tagGt === -1) {
        search = lt + 5;
        continue;
      }
      if (isOgOrTwitterOrDescMetaTag(lower.slice(lt, tagGt + 1))) {
        removeEnd = tagGt + 1;
      } else {
        search = tagGt + 1;
        continue;
      }
    } else if (lower.startsWith('<link', lt) && isTagBoundary(lower[lt + 5])) {
      const tagGt = lower.indexOf('>', lt + 5);
      if (tagGt === -1) {
        search = lt + 5;
        continue;
      }
      if (isCanonicalLinkTag(lower.slice(lt, tagGt + 1))) {
        removeEnd = tagGt + 1;
      } else {
        search = tagGt + 1;
        continue;
      }
    } else if (!noMoreClosingScript && lower.startsWith('<script', lt) && isTagBoundary(lower[lt + 7])) {
      const openGt = lower.indexOf('>', lt + 7);
      if (openGt === -1) {
        search = lt + 7;
        continue;
      }
      if (isJsonLdScriptTag(lower.slice(lt, openGt + 1))) {
        const closing = findClosingTag(lower, 'script', openGt + 1);
        if (!closing) {
          noMoreClosingScript = true;
          search = openGt + 1;
          continue;
        }
        removeEnd = closing.end;
      } else {
        search = openGt + 1;
        continue;
      }
    } else {
      search = lt + 1;
      continue;
    }

    let cutStart = lt;
    while (cutStart > cursor && (innerHead[cutStart - 1] === ' ' || innerHead[cutStart - 1] === '\t')) {
      cutStart -= 1;
    }
    let cutEnd = removeEnd;
    while (cutEnd < innerHead.length && (innerHead[cutEnd] === ' ' || innerHead[cutEnd] === '\t')) {
      cutEnd += 1;
    }
    if (innerHead[cutEnd] === '\r') {
      cutEnd += 1;
    }
    if (innerHead[cutEnd] === '\n') {
      cutEnd += 1;
    }

    if (cutStart > cursor) {
      out.push(innerHead.slice(cursor, cutStart));
    }
    cursor = cutEnd;
    search = cutEnd;
  }

  if (cursor < innerHead.length) {
    out.push(innerHead.slice(cursor));
  }
  return out.join('').trimEnd();
}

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
  readonly jsonLd?: Record<string, unknown> | null | undefined;
}): string {
  const { metadata, siteName, canonicalUrl, absoluteImageUrl, jsonLd } = params;
  const title = escapeXml(metadata.title);
  const description = escapeXml(metadata.description);
  const escapedSiteName = escapeXml(siteName);
  const escapedUrl = escapeXml(canonicalUrl);
  const escapedImage = escapeXml(absoluteImageUrl);
  const escapedAlt = escapeXml(metadata.imageAlt);

  const lines = [
    `    <title>${title}</title>`,
    `    <meta name="description" content="${description}" />`,
    `    <link rel="canonical" href="${escapedUrl}" />`,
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
  ];

  if (jsonLd) {
    lines.push(`    ${renderJsonLdScriptTag(jsonLd)}`);
  }

  return lines.join('\n');
}

export function rewriteHtmlHeadWithOgTags(html: string, headTagsBlock: string): string {
  const section = findHeadSection(html);
  if (!section) {
    return html;
  }
  const openTag = html.slice(section.start, section.openEnd);
  const innerHead = html.slice(section.openEnd, section.closeStart);
  const closeTag = html.slice(section.closeStart, section.end);

  const stripped = stripExistingOgAndTitleTags(innerHead);

  const updatedHead = `${openTag}${stripped}\n${headTagsBlock}\n  ${closeTag}`;
  return `${html.slice(0, section.start)}${updatedHead}${html.slice(section.end)}`;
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

function resolveCanonicalOrigin(canonicalUrl: string | null, fallbackOrigin: string): string {
  const normalized = resolveSeoCanonicalOrigin(canonicalUrl, fallbackOrigin);
  if (normalized) {
    try {
      return new URL(normalized).origin;
    } catch {
      // Fall back to request origin when configured canonicalUrl is malformed.
    }
  }
  return fallbackOrigin;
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
  const canonicalOrigin = resolveCanonicalOrigin(spec.canonicalUrl, url.origin);
  const canonicalUrl = buildCanonicalRouteUrl(canonicalOrigin, url.pathname);
  const canReadEntities = mode === 'public' || hasPrivateArchiveViewerAccess(principal);

  if (!canReadEntities) {
    const genericMeta = resolveRouteOgMetadata({
      siteConfig,
      route: { kind: 'site' },
    });
    return renderRouteOgHeadTags({
      metadata: genericMeta,
      siteName: spec.siteName,
      canonicalUrl,
      absoluteImageUrl: toAbsoluteOriginUrl(canonicalOrigin, genericMeta.imagePath),
      jsonLd: null,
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
  const absoluteImageUrl = toAbsoluteOriginUrl(canonicalOrigin, metadata.imagePath);
  const jsonLd = buildRouteJsonLd({
    siteConfig,
    route,
    canonicalUrl,
    person,
    place,
    ...(refYear !== undefined ? { referenceYear: refYear } : {}),
    imageUrl: absoluteImageUrl,
  });

  return renderRouteOgHeadTags({
    metadata,
    siteName: spec.siteName,
    canonicalUrl,
    absoluteImageUrl,
    jsonLd,
  });
}
