import {
  type CallerPrincipal,
  type Clock,
  type EntityReadStore,
  escapeXml,
  KINLOOM_OG_DIMENSIONS,
  type KinloomSiteConfig,
  type OgRouteDescriptor,
  type Place,
  type RawPerson,
  type RouteOgMetadata,
  resolveBrandSpec,
  resolveRouteOgMetadata,
} from '@kinloom/core';
import { sanitizeNextPath } from '../services/authService.js';
import {
  appendOgPreviewKeyToUrl,
  isWellFormedOgPreviewKey,
  lookupActivePersonForOg,
  lookupActivePlaceForOg,
  OG_PREVIEW_QUERY_PARAM,
  resolveOgPreviewTargetForPath,
  signOgPreviewKey,
  verifyOgPreviewKey,
} from './ogPreviewKey.js';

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

function isOgOrTwitterOrDescMetaTag(tagLower: string): boolean {
  let i = 5;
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
    if (attrName === 'property' && attrValue.startsWith('og:')) {
      return true;
    }
    if (attrName === 'name' && (attrValue === 'description' || attrValue.startsWith('twitter:'))) {
      return true;
    }
  }
  return false;
}

function stripExistingOgAndTitleTags(innerHead: string): string {
  const lower = innerHead.toLowerCase();
  const out: string[] = [];
  let cursor = 0;
  let search = 0;
  let noMoreClosingTitle = false;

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

export function toAbsoluteOriginUrl(origin: string, pathOrUrl: string): string {
  const trimmed = pathOrUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${origin}${normalizedPath}`;
}

function buildAuthorizedOgImageUrl(canonicalOrigin: string, imagePath: string, ogKey: string): string {
  const absoluteUrl = toAbsoluteOriginUrl(canonicalOrigin, imagePath);
  if (imagePath.startsWith('/og/') && imagePath !== '/og/site.png') {
    return appendOgPreviewKeyToUrl(absoluteUrl, ogKey);
  }
  return absoluteUrl;
}

function resolveCanonicalOrigin(canonicalUrl: string | null, fallbackOrigin: string): string {
  if (canonicalUrl) {
    try {
      return new URL(canonicalUrl).origin;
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
  readonly sessionSecret?: string | undefined;
  readonly previousSessionSecret?: string | undefined;
  readonly previewInvite?: ((token: string) => Promise<{ readonly status: string }>) | undefined;
}): Promise<string | null> {
  const {
    url,
    mode,
    principal,
    siteConfig,
    entityStore,
    clock,
    sessionSecret,
    previousSessionSecret,
    previewInvite,
  } = params;

  const spec = resolveBrandSpec(siteConfig);
  const canonicalOrigin = resolveCanonicalOrigin(spec.canonicalUrl, url.origin);
  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length === 2 && segments[0] === 'invite' && segments[1]) {
    if (!sessionSecret || !previewInvite) {
      return null;
    }
    const inviteToken = safeDecodeSegment(segments[1]);
    const preview = await previewInvite(inviteToken);
    if (preview.status !== 'active') {
      return null;
    }
    const safeNext = sanitizeNextPath(url.searchParams.get('next'));
    const nextPathname = new URL(safeNext, 'https://kinloom.local').pathname;
    const resolved = await resolveOgPreviewTargetForPath({
      pathname: nextPathname,
      entityStore,
      siteConfig,
      clock,
    });
    if (resolved.status !== 'eligible') {
      return null;
    }
    const metadata = resolveRouteOgMetadata({
      siteConfig,
      route: resolved.target,
      person: resolved.person ?? null,
      place: resolved.place ?? null,
      ...(refYear !== undefined ? { referenceYear: refYear } : {}),
    });
    if (metadata.redacted) {
      return null;
    }
    const ogKey = await signOgPreviewKey(resolved.target, sessionSecret);
    return renderRouteOgHeadTags({
      metadata,
      siteName: spec.siteName,
      canonicalUrl: appendOgPreviewKeyToUrl(`${canonicalOrigin}${nextPathname}`, ogKey),
      absoluteImageUrl: buildAuthorizedOgImageUrl(canonicalOrigin, metadata.imagePath, ogKey),
    });
  }

  const route = parseOgHtmlRoute(url.pathname);
  if (!route) {
    return null;
  }

  const canReadEntities = mode === 'public' || hasPrivateArchiveViewerAccess(principal);

  if (!canReadEntities) {
    const rawOgKey = url.searchParams.get(OG_PREVIEW_QUERY_PARAM);
    if (route.kind !== 'site' && sessionSecret && isWellFormedOgPreviewKey(rawOgKey)) {
      const resolved = await resolveOgPreviewTargetForPath({
        pathname: url.pathname,
        entityStore,
        siteConfig,
        clock,
      });
      if (resolved.status === 'eligible') {
        const verified = await verifyOgPreviewKey({
          key: rawOgKey,
          target: resolved.target,
          sessionSecret,
          previousSessionSecret,
        });
        if (verified) {
          const metadata = resolveRouteOgMetadata({
            siteConfig,
            route: resolved.target,
            person: resolved.person ?? null,
            place: resolved.place ?? null,
            ...(refYear !== undefined ? { referenceYear: refYear } : {}),
          });
          if (!metadata.redacted) {
            return renderRouteOgHeadTags({
              metadata,
              siteName: spec.siteName,
              canonicalUrl: appendOgPreviewKeyToUrl(`${canonicalOrigin}${url.pathname}`, rawOgKey),
              absoluteImageUrl: buildAuthorizedOgImageUrl(canonicalOrigin, metadata.imagePath, rawOgKey),
            });
          }
        }
      }
    }

    const genericMeta = resolveRouteOgMetadata({
      siteConfig,
      route: { kind: 'site' },
    });
    return renderRouteOgHeadTags({
      metadata: genericMeta,
      siteName: spec.siteName,
      canonicalUrl: `${canonicalOrigin}${url.pathname}`,
      absoluteImageUrl: toAbsoluteOriginUrl(canonicalOrigin, genericMeta.imagePath),
    });
  }

  let person: RawPerson | null = null;
  let place: Place | null = null;

  if (route.kind === 'person' && route.id) {
    person = await lookupActivePersonForOg(entityStore, route.id);
  } else if (route.kind === 'place' && route.id) {
    place = await lookupActivePlaceForOg(entityStore, route.id);
  }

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
    canonicalUrl: `${canonicalOrigin}${url.pathname}`,
    absoluteImageUrl: toAbsoluteOriginUrl(canonicalOrigin, metadata.imagePath),
  });
}
