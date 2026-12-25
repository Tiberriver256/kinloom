import {
  type AssetHandler,
  buildCanonicalRouteUrl,
  buildReadingDocumentPath,
  buildRouteJsonLd,
  buildWebSiteJsonLd,
  type CallerPrincipal,
  type Clock,
  type EntityReadStore,
  escapeXml,
  extractCollectionsFromEntityRows,
  extractPodcastEpisodes,
  isOgPersonRedacted,
  KINLOOM_OG_DIMENSIONS,
  type KinloomSiteConfig,
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  LIGHTBOX_ITEM_QUERY_PARAM,
  type OgAudioEpisodeMetadataInput,
  type OgBookMetadataInput,
  type OgKinshipMetadataInput,
  type OgMediaMetadataInput,
  type OgReadingDocumentMetadataInput,
  type OgRecipeMetadataInput,
  type OgRouteDescriptor,
  type OgStoryMetadataInput,
  type Place,
  type PodcastEpisode,
  parseReadingDocumentRoute,
  type RawPerson,
  READING_ROUTE_PREFIX,
  type RevisionId,
  type RouteOgMetadata,
  renderJsonLdScriptTag,
  resolveBrandSpec,
  resolveRouteOgMetadata,
  resolveSeoCanonicalOrigin,
  type SeoBookJsonLdInput,
  type SeoReadingDocumentJsonLdInput,
  type SeoRecipeJsonLdInput,
  type SeoStoryJsonLdInput,
} from '@kinloom/core';
import { sanitizeNextPath } from '../services/authService.js';
import { loadActiveFeedEntities } from '../services/feedHelpers.js';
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
import {
  appendOgPreviewKeyToUrl,
  isWellFormedOgPreviewKey,
  OG_PREVIEW_QUERY_PARAM,
  resolveOgPreviewTargetForPath,
  signOgPreviewKey,
  verifyOgPreviewKey,
} from './ogPreviewKey.js';
import type { KinloomServerPlugin, KinloomServerPorts } from './pluginLifecycle.js';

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

function isRssAlternateLinkTag(tagLower: string): boolean {
  const attrs = parseTagAttributesLower(tagLower, 5);
  const rel = attrs.get('rel');
  const typeAttr = attrs.get('type');
  if (!rel || !typeAttr) {
    return false;
  }
  const relTokens = rel.trim().split(/\s+/);
  const mime = typeAttr.split(';', 1)[0]?.trim() ?? '';
  return relTokens.includes('alternate') && mime === 'application/rss+xml';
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
      const tagSlice = lower.slice(lt, tagGt + 1);
      if (isCanonicalLinkTag(tagSlice) || isRssAlternateLinkTag(tagSlice)) {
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

function normalizeCleanPathname(pathname: string): string {
  let clean = pathname;
  if (clean.length > 1) {
    let end = clean.length;
    while (end > 1 && clean.charCodeAt(end - 1) === 47) {
      end -= 1;
    }
    clean = clean.slice(0, end);
  }
  return clean;
}

export function parseOgHtmlRoute(
  pathname: string,
  searchParams?: URLSearchParams,
  siteConfig?: Pick<KinloomSiteConfig, 'branches' | 'migrationEras'>
): OgRouteDescriptor | null {
  const clean = normalizeCleanPathname(pathname);

  if (clean === '/' || clean === '') {
    return { kind: 'site' };
  }
  if (clean === '/tree') {
    const surface = sanitizeOgTreeSurface(searchParams?.get('surface'), searchParams?.get('view'));
    const anchor = sanitizeOgQueryValue(searchParams?.get('anchor'));
    const focus = sanitizeOgQueryValue(searchParams?.get('focus'));
    const branch = siteConfig
      ? sanitizeOgBranchValue(searchParams?.get('branch'), siteConfig)
      : sanitizeOgQueryValue(searchParams?.get('branch'));
    return {
      kind: 'tree',
      ...(surface ? { surface } : {}),
      ...(anchor ? { anchor } : {}),
      ...(focus ? { focus } : {}),
      ...(branch ? { branch } : {}),
    };
  }
  if (clean === '/map') {
    const person = sanitizeOgQueryValue(searchParams?.get('person'));
    const place = sanitizeOgQueryValue(searchParams?.get('place'));
    const era = siteConfig
      ? sanitizeOgEraValue(searchParams?.get('era'), siteConfig)
      : sanitizeOgQueryValue(searchParams?.get('era'));
    const year = sanitizeOgYearValue(searchParams?.get('year'));
    return {
      kind: 'map',
      ...(person ? { person } : {}),
      ...(place ? { place } : {}),
      ...(era ? { era } : {}),
      ...(year ? { year } : {}),
    };
  }
  if (clean === '/kinship') {
    const from = sanitizeOgQueryValue(searchParams?.get('from'));
    const to = sanitizeOgQueryValue(searchParams?.get('to'));
    return {
      kind: 'kinship',
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    };
  }
  if (clean === '/time') {
    const year = sanitizeOgYearValue(searchParams?.get('year'));
    const era = siteConfig
      ? sanitizeOgEraValue(searchParams?.get('era'), siteConfig)
      : sanitizeOgQueryValue(searchParams?.get('era'));
    return {
      kind: 'time',
      ...(year ? { year } : {}),
      ...(era ? { era } : {}),
    };
  }
  if (clean === '/evidence') {
    const tab = sanitizeOgEvidenceTab(searchParams?.get('tab'));
    const item = sanitizeOgQueryValue(searchParams?.get(LIGHTBOX_ITEM_QUERY_PARAM));
    const callout = item ? sanitizeOgQueryValue(searchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM)) : undefined;
    const read = sanitizeOgReadingSourceId(searchParams?.get('read'));
    const page = read ? sanitizeOgReadingPage(searchParams?.get('page')) : undefined;
    return {
      kind: 'evidence',
      ...(tab ? { tab } : {}),
      ...(item ? { item } : {}),
      ...(callout ? { callout } : {}),
      ...(read ? { read } : {}),
      ...(page !== undefined ? { page } : {}),
    };
  }
  if (clean === '/places') {
    return { kind: 'places' };
  }
  if (clean === '/stories') {
    return { kind: 'stories' };
  }
  if (clean === '/recipes') {
    return { kind: 'recipes' };
  }
  if (clean === '/books') {
    const format = sanitizeOgBookFormat(searchParams?.get('format'));
    const volume = sanitizeOgBookVolume(searchParams?.get('volume'));
    return {
      kind: 'books',
      ...(format ? { format } : {}),
      ...(volume !== undefined ? { volume } : {}),
    };
  }
  if (clean === '/podcast') {
    const audio = sanitizeOgQueryValue(searchParams?.get('audio'));
    const t = audio ? sanitizeOgAudioTimestamp(searchParams?.get('t')) : undefined;
    return {
      kind: 'podcast',
      ...(audio ? { audio } : {}),
      ...(t !== undefined ? { t } : {}),
    };
  }

  const segments = clean.split('/').filter(Boolean);
  if (segments.length === 2 && segments[0] === 'evidence' && segments[1]) {
    const parsedReading = parseReadingDocumentRoute(clean, searchParams);
    if (!parsedReading || parsedReading.source !== 'path') {
      return null;
    }
    return {
      kind: 'evidence',
      read: parsedReading.sourceId,
      ...(parsedReading.page !== undefined ? { page: parsedReading.page } : {}),
    };
  }
  if (segments.length === 2 && segments[0] === 'person' && segments[1]) {
    const item = sanitizeOgQueryValue(searchParams?.get(LIGHTBOX_ITEM_QUERY_PARAM));
    const callout = item ? sanitizeOgQueryValue(searchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM)) : undefined;
    const audio = sanitizeOgQueryValue(searchParams?.get('audio'));
    const t = audio ? sanitizeOgAudioTimestamp(searchParams?.get('t')) : undefined;
    return {
      kind: 'person',
      id: safeDecodeSegment(segments[1]),
      ...(item ? { item } : {}),
      ...(callout ? { callout } : {}),
      ...(audio ? { audio } : {}),
      ...(t !== undefined ? { t } : {}),
    };
  }
  if (segments.length === 2 && segments[0] === 'place' && segments[1]) {
    return { kind: 'place', id: safeDecodeSegment(segments[1]) };
  }
  if (segments.length === 2 && segments[0] === 'stories' && segments[1]) {
    const audio = sanitizeOgQueryValue(searchParams?.get('audio'));
    const t = audio ? sanitizeOgAudioTimestamp(searchParams?.get('t')) : undefined;
    return {
      kind: 'story',
      slug: safeDecodeSegment(segments[1]),
      ...(audio ? { audio } : {}),
      ...(t !== undefined ? { t } : {}),
    };
  }
  if (segments.length === 2 && segments[0] === 'recipes' && segments[1]) {
    const item = sanitizeOgQueryValue(searchParams?.get(LIGHTBOX_ITEM_QUERY_PARAM));
    const callout = item ? sanitizeOgQueryValue(searchParams?.get(LIGHTBOX_CALLOUT_QUERY_PARAM)) : undefined;
    return {
      kind: 'recipe',
      slug: safeDecodeSegment(segments[1]),
      ...(item ? { item } : {}),
      ...(callout ? { callout } : {}),
    };
  }

  return null;
}

export function buildCanonicalQueryString(
  route: OgRouteDescriptor,
  redacted: boolean,
  resolvedFlags?: {
    readonly focusResolved?: boolean;
    readonly anchorResolved?: boolean;
    readonly mapPersonResolved?: boolean;
    readonly mapPlaceResolved?: boolean;
    readonly kinshipResolved?: boolean;
    readonly itemResolved?: boolean;
    readonly calloutResolved?: boolean;
    readonly evidenceTab?: string | undefined;
    readonly readingResolved?: boolean;
    readonly audioResolved?: boolean;
  }
): string {
  const params = new URLSearchParams();
  if (route.kind === 'kinship') {
    if (!redacted && resolvedFlags?.kinshipResolved !== false) {
      if (route.from) params.set('from', route.from);
      if (route.to) params.set('to', route.to);
    }
  } else if (route.kind === 'tree') {
    if (route.surface === 'fan') {
      params.set('surface', 'fan');
    }
    if (!redacted && route.anchor && resolvedFlags?.anchorResolved !== false) {
      params.set('anchor', route.anchor);
    }
    if (!redacted && route.focus && resolvedFlags?.focusResolved !== false) {
      params.set('focus', route.focus);
    }
    if (route.branch) {
      params.set('branch', route.branch);
    }
  } else if (route.kind === 'map') {
    if (!redacted && route.person && resolvedFlags?.mapPersonResolved !== false) {
      params.set('person', route.person);
    }
    if (!redacted) {
      if (route.place && resolvedFlags?.mapPlaceResolved !== false) params.set('place', route.place);
      if (route.era) params.set('era', route.era);
      if (route.year) params.set('year', route.year);
    }
  } else if (route.kind === 'time') {
    if (route.year) params.set('year', route.year);
    if (route.era) params.set('era', route.era);
  } else if (route.kind === 'evidence') {
    if (!redacted && route.read && resolvedFlags?.readingResolved !== false) {
      params.set('read', route.read);
      if (route.page !== undefined) {
        params.set('page', String(route.page));
      }
    } else if (route.tab) {
      params.set('tab', route.tab);
    }
    if (!redacted && route.item && resolvedFlags?.itemResolved !== false) {
      params.set(LIGHTBOX_ITEM_QUERY_PARAM, route.item);
      if (route.callout && resolvedFlags?.calloutResolved !== false) {
        params.set(LIGHTBOX_CALLOUT_QUERY_PARAM, route.callout);
      }
    }
  } else if (route.kind === 'person' || route.kind === 'recipe') {
    if (!redacted && route.item && resolvedFlags?.itemResolved !== false) {
      params.set(LIGHTBOX_ITEM_QUERY_PARAM, route.item);
      if (route.callout && resolvedFlags?.calloutResolved !== false) {
        params.set(LIGHTBOX_CALLOUT_QUERY_PARAM, route.callout);
      }
    }
    if (!redacted && route.kind === 'person' && route.audio && resolvedFlags?.audioResolved !== false) {
      params.set('audio', route.audio);
      if (route.t !== undefined) {
        params.set('t', String(route.t));
      }
    }
  } else if (route.kind === 'podcast' || route.kind === 'story') {
    if (!redacted && route.audio && resolvedFlags?.audioResolved !== false) {
      params.set('audio', route.audio);
      if (route.t !== undefined) {
        params.set('t', String(route.t));
      }
    }
  } else if (route.kind === 'media') {
    if (resolvedFlags?.evidenceTab) {
      params.set('tab', resolvedFlags.evidenceTab);
    }
    if (!redacted && route.id) {
      params.set(LIGHTBOX_ITEM_QUERY_PARAM, route.id);
      if (route.callout) {
        params.set(LIGHTBOX_CALLOUT_QUERY_PARAM, route.callout);
      }
    }
  } else if (route.kind === 'books') {
    if (route.format) params.set('format', route.format);
    if (route.volume !== undefined) params.set('volume', String(route.volume));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function buildCanonicalUrlForRoute(params: {
  readonly canonicalOrigin: string;
  readonly pathname: string;
  readonly route: OgRouteDescriptor;
  readonly redacted: boolean;
  readonly resolvedFlags?: {
    readonly focusResolved?: boolean;
    readonly anchorResolved?: boolean;
    readonly mapPersonResolved?: boolean;
    readonly mapPlaceResolved?: boolean;
    readonly kinshipResolved?: boolean;
    readonly itemResolved?: boolean;
    readonly calloutResolved?: boolean;
    readonly evidenceTab?: string | undefined;
    readonly readingResolved?: boolean;
    readonly readingSourceId?: string | undefined;
    readonly audioResolved?: boolean;
  };
}): string {
  const { canonicalOrigin, pathname, route, redacted, resolvedFlags } = params;
  if (route.kind === 'evidence' && route.read) {
    if (!redacted && resolvedFlags?.readingResolved !== false) {
      const sourceId = resolvedFlags?.readingSourceId ?? route.read;
      const readingPath = buildReadingDocumentPath({
        sourceId,
        ...(route.page !== undefined ? { page: route.page } : {}),
      });
      const queryIndex = readingPath.indexOf('?');
      const pathPart = queryIndex >= 0 ? readingPath.slice(0, queryIndex) : readingPath;
      const queryPart = queryIndex >= 0 ? readingPath.slice(queryIndex) : '';
      return `${buildCanonicalRouteUrl(canonicalOrigin, pathPart)}${queryPart}`;
    }
    const fallbackQuery = buildCanonicalQueryString(route, true, resolvedFlags);
    return `${buildCanonicalRouteUrl(canonicalOrigin, READING_ROUTE_PREFIX)}${fallbackQuery}`;
  }
  const canonicalQuery = buildCanonicalQueryString(route, redacted, resolvedFlags);
  return `${buildCanonicalRouteUrl(canonicalOrigin, pathname)}${canonicalQuery}`;
}

export interface RssFeedDiscoveryLink {
  readonly href: string;
  readonly title: string;
}

export function renderRouteOgHeadTags(params: {
  readonly metadata: RouteOgMetadata;
  readonly siteName: string;
  readonly canonicalUrl: string;
  readonly absoluteImageUrl: string;
  readonly jsonLd?: Record<string, unknown> | null | undefined;
  readonly rssFeed?: RssFeedDiscoveryLink | null | undefined;
}): string {
  const { metadata, siteName, canonicalUrl, absoluteImageUrl, jsonLd, rssFeed } = params;
  const title = escapeXml(metadata.title);
  const description = escapeXml(metadata.description);
  const escapedSiteName = escapeXml(siteName);
  const escapedUrl = escapeXml(canonicalUrl);
  const escapedImage = escapeXml(absoluteImageUrl);
  const escapedAlt = escapeXml(metadata.imageAlt);
  const rssHref = !metadata.redacted ? rssFeed?.href.trim() : '';
  const rssTitle = rssFeed?.title.trim() || `${siteName} Podcast`;

  const lines = [
    `    <title>${title}</title>`,
    `    <meta name="description" content="${description}" />`,
    `    <link rel="canonical" href="${escapedUrl}" />`,
    ...(rssHref
      ? [
          `    <link rel="alternate" type="application/rss+xml" title="${escapeXml(rssTitle)}" href="${escapeXml(rssHref)}" />`,
        ]
      : []),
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

export type CompiledHtmlHeadRewriter = (headTagsBlock: string) => string;

/**
 * Precompiles an HTML document template by scanning `<head>...</head>` and stripping
 * existing title, description, canonical link, OG/Twitter meta, and JSON-LD script tags once.
 * Returns a reusable rewriter that splices per-route `headTagsBlock` strings via direct concatenation.
 *
 * Living-person privacy state: pure string templating helper; callers must pass already
 * privacy-filtered `headTagsBlock` markup from `resolveRouteHeadTagsBlock` or `renderRouteOgHeadTags`.
 */
export function compileHtmlHeadOgRewriter(html: string): CompiledHtmlHeadRewriter {
  const section = findHeadSection(html);
  if (!section) {
    return () => html;
  }
  const openTag = html.slice(section.start, section.openEnd);
  const innerHead = html.slice(section.openEnd, section.closeStart);
  const closeTag = html.slice(section.closeStart, section.end);

  const stripped = stripExistingOgAndTitleTags(innerHead);
  const prefix = `${html.slice(0, section.start)}${openTag}${stripped}\n`;
  const suffix = `\n  ${closeTag}${html.slice(section.end)}`;

  return (headTagsBlock: string): string => `${prefix}${headTagsBlock}${suffix}`;
}

export function rewriteHtmlHeadWithOgTags(html: string, headTagsBlock: string): string {
  return compileHtmlHeadOgRewriter(html)(headTagsBlock);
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

const PUBLIC_PODCAST_SEO_ENTITY_TYPES = ['person', 'narrative'] as const;
const MAX_LOCAL_PODCAST_SEO_CACHE_ENTRIES = 16;

export interface CachedPublicPodcastSeoEpisodes {
  readonly headRevisionId: RevisionId;
  readonly referenceYear: number;
  readonly episodes: readonly PodcastEpisode[];
}

/**
 * Plain-data backing store for public `/podcast` HTML SEO episodes.
 * Implementations MUST store only resolved plain episode arrays (never `Promise`s or
 * request-scoped I/O handles) so entries can be safely shared across warm Cloudflare Workers
 * requests without triggering Error 1101.
 */
export interface PublicPodcastSeoEpisodeCacheStore {
  get(referenceYear: number): CachedPublicPodcastSeoEpisodes | null;
  set(entry: CachedPublicPodcastSeoEpisodes): void;
  delete?(referenceYear: number): void;
}

export interface PublicPodcastSeoEpisodeCache {
  load(referenceYear: number): Promise<readonly PodcastEpisode[]>;
}

function createInMemoryPodcastSeoEpisodeCacheStore(): PublicPodcastSeoEpisodeCacheStore {
  const entries = new Map<number, CachedPublicPodcastSeoEpisodes>();
  return {
    get(referenceYear: number): CachedPublicPodcastSeoEpisodes | null {
      const cached = entries.get(referenceYear);
      return cached && Number.isFinite(cached.headRevisionId) && cached.headRevisionId > 0 ? cached : null;
    },
    set(entry: CachedPublicPodcastSeoEpisodes): void {
      if (!Number.isFinite(entry.headRevisionId) || entry.headRevisionId <= 0) {
        return;
      }
      const existing = entries.get(entry.referenceYear);
      if (existing && entry.headRevisionId < existing.headRevisionId) {
        return;
      }
      if (!existing && entries.size >= MAX_LOCAL_PODCAST_SEO_CACHE_ENTRIES) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey !== undefined) {
          entries.delete(oldestKey);
        }
      }
      entries.set(entry.referenceYear, entry);
    },
    delete(referenceYear: number): void {
      entries.delete(referenceYear);
    },
  };
}

function buildPublicPodcastSeoEpisodes(params: {
  readonly entities: Parameters<typeof extractCollectionsFromEntityRows>[0];
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear: number;
}): readonly PodcastEpisode[] {
  const collections = extractCollectionsFromEntityRows(params.entities, PUBLIC_PODCAST_SEO_ENTITY_TYPES);
  return extractPodcastEpisodes({
    people: collections.people,
    narratives: collections.narratives,
    privacy: params.siteConfig.privacy,
    referenceYear: params.referenceYear,
  });
}

/**
 * Creates a revision-keyed cache for public `/podcast` HTML SEO episodes.
 * Reads raw `person` and `narrative` entity rows from `repository`, filters out living people
 * and living-linked narratives via `extractPodcastEpisodes` using `siteConfig.privacy` and
 * `referenceYear`, and caches the resulting plain public-safe episodes by `(headRevisionId, referenceYear)`
 * without loading documentary stories, probing R2 media sizes, or sharing I/O Promises across requests.
 *
 * Cold requests skip `getHeadRevisionId()` and execute a single `loadActiveEntitiesByTypes` read;
 * warm requests validate `headRevisionId > 0` before returning cached episodes.
 */
export function createPublicPodcastSeoEpisodeCache(params: {
  readonly repository: EntityReadStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly store?: PublicPodcastSeoEpisodeCacheStore | undefined;
}): PublicPodcastSeoEpisodeCache {
  const cacheStore = params.store ?? createInMemoryPodcastSeoEpisodeCacheStore();

  return {
    async load(referenceYear: number): Promise<readonly PodcastEpisode[]> {
      const cached = cacheStore.get(referenceYear);
      if (cached !== null && Number.isFinite(cached.headRevisionId) && cached.headRevisionId > 0) {
        const headRevisionId = await params.repository.getHeadRevisionId();
        if (
          Number.isFinite(headRevisionId) &&
          headRevisionId > 0 &&
          headRevisionId === cached.headRevisionId
        ) {
          return cached.episodes;
        }
        if (!Number.isFinite(headRevisionId) || headRevisionId <= 0) {
          cacheStore.delete?.(referenceYear);
        }
      }

      // Execute independently per request; never share I/O Promises across requests (Cloudflare Error 1101).
      const loaded = await loadActiveFeedEntities(params.repository, PUBLIC_PODCAST_SEO_ENTITY_TYPES);
      const episodes = buildPublicPodcastSeoEpisodes({
        entities: loaded.entities,
        siteConfig: params.siteConfig,
        referenceYear,
      });
      if (Number.isFinite(loaded.head_revision_id) && loaded.head_revision_id > 0) {
        cacheStore.set({
          headRevisionId: loaded.head_revision_id,
          referenceYear,
          episodes,
        });
      } else {
        cacheStore.delete?.(referenceYear);
      }
      return episodes;
    },
  };
}

async function loadPublicPodcastEpisodesForSeo(params: {
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear: number;
}): Promise<readonly PodcastEpisode[]> {
  const { entityStore, siteConfig, referenceYear } = params;
  const entities =
    typeof entityStore.loadActiveEntitiesByTypes === 'function'
      ? (await entityStore.loadActiveEntitiesByTypes(PUBLIC_PODCAST_SEO_ENTITY_TYPES)).entities
      : typeof entityStore.loadActiveSnapshot === 'function'
        ? (await entityStore.loadActiveSnapshot()).entities
        : null;
  if (!entities) {
    return [];
  }
  return buildPublicPodcastSeoEpisodes({
    entities,
    siteConfig,
    referenceYear,
  });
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

/**
 * Resolves the HTML `<head>` OG/Twitter tag block for an incoming HTML request.
 * Preserves signed `?og=v1.<hmac>` private-archive preview keys and `/invite/:token?next=...`
 * link-preview rewriting without redeeming invites, evaluates living-person privacy rules on
 * raw person records, strips unrecognized or redacted query parameters from `og:url`, fails
 * closed in private mode for unauthenticated callers, and falls back to site-level metadata
 * with an absolute `og:image` URL for unmapped SPA routes.
 */
export async function resolveRouteHeadTagsBlock(params: {
  readonly url: URL;
  readonly mode: 'private' | 'public';
  readonly principal: CallerPrincipal;
  readonly siteConfig: KinloomSiteConfig;
  readonly entityStore: OgEntityStore;
  readonly clock?: Clock | undefined;
  readonly assetHandler?: AssetHandler | undefined;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly sessionSecret?: string | undefined;
  readonly previousSessionSecret?: string | undefined;
  readonly previewInvite?: ((token: string) => Promise<{ readonly status: string }>) | undefined;
  readonly podcastEpisodesCache?: PublicPodcastSeoEpisodeCache | undefined;
}): Promise<string | null> {
  const {
    url,
    mode,
    principal,
    siteConfig,
    entityStore,
    clock,
    assetHandler,
    plugins,
    ports,
    sessionSecret,
    previousSessionSecret,
    previewInvite,
    podcastEpisodesCache,
  } = params;

  const cleanPath = normalizeCleanPathname(url.pathname);
  if (cleanPath === '/privacy' || cleanPath === '/invite') {
    return null;
  }

  const spec = resolveBrandSpec(siteConfig);
  const canonicalOrigin = resolveCanonicalOrigin(spec.canonicalUrl, url.origin);
  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();

  const segments = cleanPath.split('/').filter(Boolean);
  if (segments.length === 2 && segments[0] === 'invite' && segments[1]) {
    if (sessionSecret && previewInvite) {
      const inviteToken = safeDecodeSegment(segments[1]);
      const preview = await previewInvite(inviteToken);
      if (preview.status === 'active') {
        const safeNext = sanitizeNextPath(url.searchParams.get('next'));
        const nextUrl = new URL(safeNext, 'https://kinloom.local');
        const resolved = await resolveOgPreviewTargetForPath({
          pathname: nextUrl.pathname,
          searchParams: nextUrl.searchParams,
          entityStore,
          siteConfig,
          clock,
          assetHandler,
          origin: url.origin,
          plugins,
          ports,
          mode,
        });
        if (resolved.status === 'eligible') {
          const metadata = resolveRouteOgMetadata({
            siteConfig,
            route: resolved.target,
            person: resolved.person ?? null,
            place: resolved.place ?? null,
            focusPerson: resolved.focusPerson ?? null,
            anchorPerson: resolved.anchorPerson ?? null,
            fromPerson: resolved.fromPerson ?? null,
            toPerson: resolved.toPerson ?? null,
            kinship: resolved.kinship ?? null,
            story: resolved.story ?? null,
            recipe: resolved.recipe ?? null,
            media: resolved.media ?? null,
            audioEpisode: resolved.audioEpisode ?? null,
            readingDocument: resolved.readingDocument ?? null,
            book: resolved.book ?? null,
            ...(refYear !== undefined ? { referenceYear: refYear } : {}),
          });
          if (!metadata.redacted) {
            const ogKey = await signOgPreviewKey(resolved.target, sessionSecret);
            const canonicalBase = buildCanonicalUrlForRoute({
              canonicalOrigin,
              pathname: nextUrl.pathname,
              route: resolved.target,
              redacted: metadata.redacted,
              resolvedFlags: {
                focusResolved: Boolean(resolved.focusPerson),
                anchorResolved: Boolean(resolved.anchorPerson),
                mapPersonResolved: Boolean(resolved.person),
                mapPlaceResolved: Boolean(resolved.place),
                kinshipResolved: Boolean(resolved.fromPerson && resolved.toPerson),
                evidenceTab:
                  nextUrl.pathname === '/evidence'
                    ? sanitizeOgEvidenceTab(nextUrl.searchParams.get('tab'))
                    : undefined,
                readingResolved: Boolean(resolved.readingDocument),
                readingSourceId: resolved.readingDocument?.sourceId,
                audioResolved: Boolean(resolved.audioEpisode),
              },
            });
            return renderRouteOgHeadTags({
              metadata,
              siteName: spec.siteName,
              canonicalUrl: appendOgPreviewKeyToUrl(canonicalBase, ogKey),
              absoluteImageUrl: buildAuthorizedOgImageUrl(canonicalOrigin, metadata.imagePath, ogKey),
            });
          }
        }
      }
    }
    const genericSiteMeta = resolveRouteOgMetadata({
      siteConfig,
      route: { kind: 'site' },
    });
    const inviteSiteName = siteConfig.site.title.trim() || 'Family Archive';
    return renderRouteOgHeadTags({
      metadata: {
        ...genericSiteMeta,
        title: `You're invited to ${inviteSiteName}`,
        description: 'Open our private family archive as a guest in one tap — no account or password needed.',
      },
      siteName: spec.siteName,
      canonicalUrl: buildCanonicalRouteUrl(canonicalOrigin, '/'),
      absoluteImageUrl: toAbsoluteOriginUrl(canonicalOrigin, genericSiteMeta.imagePath),
      jsonLd: null,
    });
  }
  if (cleanPath.startsWith('/invite/')) {
    return null;
  }

  const route = parseOgHtmlRoute(url.pathname, url.searchParams, siteConfig);
  const canReadEntities = mode === 'public' || hasPrivateArchiveViewerAccess(principal);

  if (!canReadEntities) {
    const rawOgKey = url.searchParams.get(OG_PREVIEW_QUERY_PARAM);
    if (route && route.kind !== 'site' && sessionSecret && isWellFormedOgPreviewKey(rawOgKey)) {
      const resolved = await resolveOgPreviewTargetForPath({
        pathname: url.pathname,
        searchParams: url.searchParams,
        entityStore,
        siteConfig,
        clock,
        assetHandler,
        origin: url.origin,
        plugins,
        ports,
        mode,
        skipExpensiveEnrichment: true,
      });
      if (resolved.status === 'eligible') {
        const verified = await verifyOgPreviewKey({
          key: rawOgKey,
          target: resolved.target,
          sessionSecret,
          previousSessionSecret,
        });
        if (verified) {
          const kinship =
            resolved.target.kind === 'kinship' && resolved.fromPerson && resolved.toPerson
              ? await resolveKinshipOgSummary({
                  fromPerson: resolved.fromPerson,
                  toPerson: resolved.toPerson,
                  entityStore,
                  siteConfig,
                  refYear,
                })
              : (resolved.kinship ?? null);
          const metadata = resolveRouteOgMetadata({
            siteConfig,
            route: resolved.target,
            person: resolved.person ?? null,
            place: resolved.place ?? null,
            focusPerson: resolved.focusPerson ?? null,
            anchorPerson: resolved.anchorPerson ?? null,
            fromPerson: resolved.fromPerson ?? null,
            toPerson: resolved.toPerson ?? null,
            kinship,
            story: resolved.story ?? null,
            recipe: resolved.recipe ?? null,
            media: resolved.media ?? null,
            audioEpisode: resolved.audioEpisode ?? null,
            readingDocument: resolved.readingDocument ?? null,
            book: resolved.book ?? null,
            ...(refYear !== undefined ? { referenceYear: refYear } : {}),
          });
          if (!metadata.redacted) {
            const canonicalBase = buildCanonicalUrlForRoute({
              canonicalOrigin,
              pathname: url.pathname,
              route: resolved.target,
              redacted: metadata.redacted,
              resolvedFlags: {
                focusResolved: Boolean(resolved.focusPerson),
                anchorResolved: Boolean(resolved.anchorPerson),
                mapPersonResolved: Boolean(resolved.person),
                mapPlaceResolved: Boolean(resolved.place),
                kinshipResolved: Boolean(resolved.fromPerson && resolved.toPerson),
                evidenceTab:
                  cleanPath === '/evidence' ? sanitizeOgEvidenceTab(url.searchParams.get('tab')) : undefined,
                readingResolved: Boolean(resolved.readingDocument),
                readingSourceId: resolved.readingDocument?.sourceId,
                audioResolved: Boolean(resolved.audioEpisode),
              },
            });
            return renderRouteOgHeadTags({
              metadata,
              siteName: spec.siteName,
              canonicalUrl: appendOgPreviewKeyToUrl(canonicalBase, rawOgKey),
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
      canonicalUrl: buildCanonicalRouteUrl(canonicalOrigin, url.pathname),
      absoluteImageUrl: toAbsoluteOriginUrl(canonicalOrigin, genericMeta.imagePath),
      jsonLd: null,
    });
  }

  const publicRssFeed: RssFeedDiscoveryLink | null =
    mode === 'public'
      ? {
          href: toAbsoluteOriginUrl(canonicalOrigin, '/api/podcast/feed.xml'),
          title: `${siteConfig.site.title.trim() || spec.siteName} Podcast`,
        }
      : null;

  if (!route) {
    const genericMeta = resolveRouteOgMetadata({
      siteConfig,
      route: { kind: 'site' },
    });
    const unmappedCanonicalUrl = buildCanonicalRouteUrl(canonicalOrigin, url.pathname);
    const unmappedImageUrl = toAbsoluteOriginUrl(canonicalOrigin, genericMeta.imagePath);
    return renderRouteOgHeadTags({
      metadata: genericMeta,
      siteName: spec.siteName,
      canonicalUrl: unmappedCanonicalUrl,
      absoluteImageUrl: unmappedImageUrl,
      rssFeed: publicRssFeed,
      jsonLd: buildRouteJsonLd({
        siteConfig,
        route: { kind: 'site' },
        canonicalUrl: unmappedCanonicalUrl,
        imageUrl: unmappedImageUrl,
      }),
    });
  }

  let person: RawPerson | null = null;
  let place: Place | null = null;
  let focusPerson: RawPerson | null = null;
  let anchorPerson: RawPerson | null = null;
  let fromPerson: RawPerson | null = null;
  let toPerson: RawPerson | null = null;
  let kinship: OgKinshipMetadataInput | null = null;
  let story: OgStoryMetadataInput | null = null;
  let storyJsonLd: SeoStoryJsonLdInput | null = null;
  let recipe: OgRecipeMetadataInput | null = null;
  let recipeJsonLd: SeoRecipeJsonLdInput | null = null;
  let media: OgMediaMetadataInput | null = null;
  let mediaRedacted = false;
  let audioEpisode: OgAudioEpisodeMetadataInput | null = null;
  let audioEpisodeRedacted = false;
  let resolvedCalloutKey: string | undefined;
  let readingDocument: OgReadingDocumentMetadataInput | null = null;
  let readingRedacted = false;
  let book: OgBookMetadataInput | null = null;
  let bookJsonLd: SeoBookJsonLdInput | null = null;
  let effectiveRoute: OgRouteDescriptor = route;
  let podcastEpisodes: readonly PodcastEpisode[] | null = null;

  if (route.kind === 'person' && route.id) {
    person = await lookupOgPersonEntity(entityStore, route.id);
  } else if (route.kind === 'place' && route.id) {
    place = await lookupOgPlaceEntity(entityStore, route.id);
  } else if (route.kind === 'tree') {
    [focusPerson, anchorPerson] = await Promise.all([
      route.focus ? lookupOgPersonEntity(entityStore, route.focus) : Promise.resolve(null),
      route.anchor ? lookupOgPersonEntity(entityStore, route.anchor) : Promise.resolve(null),
    ]);
  } else if (route.kind === 'kinship') {
    [fromPerson, toPerson] = await Promise.all([
      route.from ? lookupOgPersonEntity(entityStore, route.from) : Promise.resolve(null),
      route.to ? lookupOgPersonEntity(entityStore, route.to) : Promise.resolve(null),
    ]);
    if (
      fromPerson &&
      toPerson &&
      !isOgPersonRedacted(fromPerson, siteConfig.privacy, refYear) &&
      !isOgPersonRedacted(toPerson, siteConfig.privacy, refYear)
    ) {
      kinship = await resolveKinshipOgSummary({
        fromPerson,
        toPerson,
        entityStore,
        siteConfig,
        refYear,
      });
    }
  } else if (route.kind === 'map') {
    [person, place] = await Promise.all([
      route.person ? lookupOgPersonEntity(entityStore, route.person) : Promise.resolve(null),
      route.place ? lookupOgPlaceEntity(entityStore, route.place) : Promise.resolve(null),
    ]);
  } else if (route.kind === 'evidence' && route.read) {
    const resolvedReading = await resolveSafeReadingDocumentForOg({
      sourceId: route.read,
      page: route.page,
      assetHandler,
      origin: url.origin,
      entityStore,
      siteConfig,
      referenceYear: refYear,
    });
    if (resolvedReading.status === 'redacted') {
      readingRedacted = true;
    } else if (resolvedReading.status === 'ok') {
      readingDocument = resolvedReading.document;
    }
  } else if (route.kind === 'story' && route.slug) {
    const resolvedStory = await resolveSafeStoryForOg({
      slug: route.slug,
      assetHandler,
      origin: url.origin,
      entityStore,
      siteConfig,
      referenceYear: refYear,
    });
    if (resolvedStory.status === 'redacted') {
      const genericMeta = resolveRouteOgMetadata({
        siteConfig,
        route: { kind: 'site' },
      });
      const redactedCanonicalUrl = buildCanonicalRouteUrl(canonicalOrigin, url.pathname);
      const redactedImageUrl = toAbsoluteOriginUrl(canonicalOrigin, genericMeta.imagePath);
      return renderRouteOgHeadTags({
        metadata: { ...genericMeta, redacted: true },
        siteName: spec.siteName,
        canonicalUrl: redactedCanonicalUrl,
        absoluteImageUrl: redactedImageUrl,
        jsonLd: buildWebSiteJsonLd({
          siteConfig,
          canonicalUrl: redactedCanonicalUrl,
          imageUrl: redactedImageUrl,
        }),
      });
    }
    if (resolvedStory.status === 'ok') {
      story = resolvedStory.story;
      storyJsonLd = {
        title: resolvedStory.story.title,
        description: resolvedStory.story.summary ?? null,
        publishedAt: resolvedStory.story.publishedAt ?? null,
        author: resolvedStory.story.author ?? null,
        subjectPerson: resolvedStory.story.person ?? null,
      };
    }
  } else if (route.kind === 'recipe' && route.slug) {
    const resolvedRecipe = await resolvePluginOgContentForRoute({
      kind: 'recipe',
      slug: route.slug,
      plugins,
      ports,
      siteConfig,
      mode,
      clock,
    });
    if (resolvedRecipe) {
      let attributedPerson: RawPerson | null = resolvedRecipe.attributedPerson ?? null;
      if (!attributedPerson && resolvedRecipe.attributedPersonId) {
        attributedPerson = await lookupOgPersonEntity(entityStore, resolvedRecipe.attributedPersonId);
      }
      const extraRedacted = Boolean(
        attributedPerson && isOgPersonRedacted(attributedPerson, siteConfig.privacy, refYear)
      );
      const isAuthorRedacted = resolvedRecipe.attributedPersonRedacted || extraRedacted;
      recipe = {
        slug: route.slug,
        title: resolvedRecipe.title,
        summary: resolvedRecipe.summary,
        attributedPersonName: isAuthorRedacted ? null : resolvedRecipe.attributedPersonName,
        attributedPerson: isAuthorRedacted ? null : attributedPerson,
        attributedPersonRedacted: isAuthorRedacted,
        sourceEra: resolvedRecipe.sourceEra,
        course: resolvedRecipe.course,
      };
      if (resolvedRecipe.recipeJsonLd) {
        const finalAuthorRedacted = isAuthorRedacted || resolvedRecipe.recipeJsonLd.authorRedacted === true;
        recipeJsonLd = {
          ...resolvedRecipe.recipeJsonLd,
          authorPerson: finalAuthorRedacted
            ? null
            : (attributedPerson ?? resolvedRecipe.recipeJsonLd.authorPerson ?? null),
          authorName: finalAuthorRedacted
            ? null
            : (resolvedRecipe.attributedPersonName ?? resolvedRecipe.recipeJsonLd.authorName ?? null),
          authorRedacted: finalAuthorRedacted,
        };
      }
    }
  } else if (route.kind === 'books') {
    const resolvedBook = await resolvePluginOgContentForRoute({
      kind: 'books',
      slug: 'books',
      format: route.format,
      volume: route.volume,
      canonicalUrl: buildCanonicalRouteUrl(canonicalOrigin, '/books'),
      plugins,
      ports,
      siteConfig,
      mode,
      clock,
    });
    if (resolvedBook?.bookMetadata?.edition === 'public') {
      book = resolvedBook.bookMetadata;
      bookJsonLd = resolvedBook.bookJsonLd ?? null;
      const maxBound =
        book.selectedFormatTotalVolumes ??
        (route.format === 'epub' ? (book.epubTotalVolumes ?? book.totalVolumes) : book.totalVolumes);
      const boundedVolume = sanitizeOgBookVolume(route.volume, maxBound);
      effectiveRoute = {
        kind: 'books',
        ...(route.format ? { format: route.format } : {}),
        ...(boundedVolume !== undefined ? { volume: boundedVolume } : {}),
      };
    }
  } else if (route.kind === 'podcast' && mode === 'public') {
    const referenceYear = refYear ?? new Date().getUTCFullYear();
    if (podcastEpisodesCache && typeof entityStore.getHeadRevisionId === 'function') {
      podcastEpisodes = await podcastEpisodesCache.load(referenceYear);
    } else {
      podcastEpisodes = await loadPublicPodcastEpisodesForSeo({
        entityStore,
        siteConfig,
        referenceYear,
      });
    }
  }

  if ((route.kind === 'person' || route.kind === 'evidence' || route.kind === 'recipe') && route.item) {
    const parentRedacted =
      (route.kind === 'person' &&
        Boolean(person && isOgPersonRedacted(person, siteConfig.privacy, refYear))) ||
      (route.kind === 'recipe' && Boolean(recipe?.attributedPersonRedacted));
    if (parentRedacted) {
      mediaRedacted = true;
    } else {
      const resolvedMedia = await resolveSafeMediaForOg({
        itemId: route.item,
        calloutParam: route.callout,
        entityStore,
        siteConfig,
        clock,
        plugins,
        ports,
        mode,
      });
      if (resolvedMedia.status === 'redacted') {
        mediaRedacted = true;
      } else if (resolvedMedia.status === 'ok') {
        media = resolvedMedia.media;
        resolvedCalloutKey = resolvedMedia.calloutKey;
      }
    }
  }

  if ((route.kind === 'podcast' || route.kind === 'person' || route.kind === 'story') && route.audio) {
    const parentRedacted =
      route.kind === 'person' && Boolean(person && isOgPersonRedacted(person, siteConfig.privacy, refYear));
    if (parentRedacted) {
      audioEpisodeRedacted = true;
    } else {
      const resolvedAudio = await resolveSafeAudioEpisodeForOg({
        audioParam: route.audio,
        tParam: route.t,
        entityStore,
        siteConfig,
        referenceYear: refYear,
      });
      if (resolvedAudio.status === 'redacted') {
        audioEpisodeRedacted = true;
      } else if (resolvedAudio.status === 'ok') {
        audioEpisode = resolvedAudio.episode;
      }
    }
  }

  const normalizedRoute: OgRouteDescriptor =
    media &&
    (effectiveRoute.kind === 'person' ||
      effectiveRoute.kind === 'evidence' ||
      effectiveRoute.kind === 'recipe')
      ? {
          ...effectiveRoute,
          item: media.id,
          ...(resolvedCalloutKey ? { callout: resolvedCalloutKey } : { callout: undefined }),
        }
      : audioEpisode &&
          (effectiveRoute.kind === 'podcast' ||
            effectiveRoute.kind === 'person' ||
            effectiveRoute.kind === 'story')
        ? {
            ...effectiveRoute,
            audio: audioEpisode.slug,
            ...(typeof audioEpisode.startSeconds === 'number'
              ? { t: audioEpisode.startSeconds }
              : { t: undefined }),
          }
        : effectiveRoute;

  const metadata = resolveRouteOgMetadata({
    siteConfig,
    route: normalizedRoute,
    person,
    place,
    focusPerson,
    anchorPerson,
    fromPerson,
    toPerson,
    kinship,
    story,
    recipe,
    media,
    mediaRedacted,
    audioEpisode,
    audioEpisodeRedacted,
    readingDocument,
    book,
    ...(refYear !== undefined ? { referenceYear: refYear } : {}),
  });

  const canonicalUrl = buildCanonicalUrlForRoute({
    canonicalOrigin,
    pathname: url.pathname,
    route: normalizedRoute,
    redacted: metadata.redacted || readingRedacted,
    resolvedFlags: {
      focusResolved: Boolean(focusPerson),
      anchorResolved: Boolean(anchorPerson),
      mapPersonResolved: Boolean(person),
      mapPlaceResolved: Boolean(place),
      kinshipResolved: Boolean(fromPerson && toPerson),
      itemResolved: Boolean(media) && !mediaRedacted,
      calloutResolved: Boolean(resolvedCalloutKey) && !mediaRedacted,
      readingResolved: Boolean(readingDocument),
      readingSourceId: readingDocument?.sourceId,
      audioResolved: Boolean(audioEpisode) && !audioEpisodeRedacted,
    },
  });
  const absoluteImageUrl = toAbsoluteOriginUrl(canonicalOrigin, metadata.imagePath);
  const readingJsonLd: SeoReadingDocumentJsonLdInput | null =
    readingDocument && !readingRedacted
      ? {
          sourceId: readingDocument.sourceId,
          title: readingDocument.title,
          description: readingDocument.excerpt ?? readingDocument.provenance ?? null,
          author: readingDocument.author ?? null,
          provenance: readingDocument.provenance ?? null,
          page: readingDocument.page ?? null,
          pageLabel: readingDocument.pageLabel ?? null,
          totalPages: readingDocument.totalPages ?? null,
        }
      : null;
  const jsonLd = buildRouteJsonLd({
    siteConfig,
    route: effectiveRoute,
    canonicalUrl,
    person,
    place,
    recipe: recipeJsonLd,
    story: storyJsonLd,
    book: bookJsonLd,
    readingDocument: readingJsonLd,
    ...(podcastEpisodes ? { podcastEpisodes } : {}),
    ...(route.kind === 'podcast' && mode === 'public'
      ? { podcastWebFeedUrl: buildCanonicalRouteUrl(canonicalOrigin, '/api/podcast/feed.xml') }
      : {}),
    ...(refYear !== undefined ? { referenceYear: refYear } : {}),
    imageUrl: absoluteImageUrl,
  });

  return renderRouteOgHeadTags({
    metadata,
    siteName: spec.siteName,
    canonicalUrl,
    absoluteImageUrl,
    rssFeed: metadata.redacted ? null : publicRssFeed,
    jsonLd,
  });
}
