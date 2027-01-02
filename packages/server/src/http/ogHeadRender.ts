import {
  escapeXml,
  KINLOOM_OG_DIMENSIONS,
  KINLOOM_PRERENDERED_OG_META_CONTENT_STATIC,
  KINLOOM_PRERENDERED_OG_META_NAME,
  type RouteOgMetadata,
  renderJsonLdScriptTag,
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
  return (
    name === 'description' ||
    name === KINLOOM_PRERENDERED_OG_META_NAME ||
    Boolean(name?.startsWith('twitter:'))
  );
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

export interface RssFeedDiscoveryLink {
  readonly href: string;
  readonly title: string;
}

/**
 * Renders privacy-filtered Open Graph, Twitter Card, canonical link, optional RSS
 * discovery link, and optional JSON-LD script tags for a route `<head>`.
 *
 * Living-person privacy state: expects pre-filtered `RouteOgMetadata` and fails closed
 * on `rssFeed` when `metadata.redacted` is true.
 */
export function renderRouteOgHeadTags(params: {
  readonly metadata: RouteOgMetadata;
  readonly siteName: string;
  readonly canonicalUrl: string;
  readonly absoluteImageUrl: string;
  readonly jsonLd?: Record<string, unknown> | null | undefined;
  readonly rssFeed?: RssFeedDiscoveryLink | null | undefined;
  readonly prerenderedStaticOg?: boolean | undefined;
}): string {
  const { metadata, siteName, canonicalUrl, absoluteImageUrl, jsonLd, rssFeed, prerenderedStaticOg } = params;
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
    ...(prerenderedStaticOg
      ? [
          `    <meta name="${KINLOOM_PRERENDERED_OG_META_NAME}" content="${KINLOOM_PRERENDERED_OG_META_CONTENT_STATIC}" />`,
        ]
      : []),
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

const MAX_COMPILED_HEAD_REWRITERS = 4;
const compiledHtmlHeadRewriterCache = new Map<string, CompiledHtmlHeadRewriter>();

export function rewriteHtmlHeadWithOgTags(html: string, headTagsBlock: string): string {
  let rewriter = compiledHtmlHeadRewriterCache.get(html);
  if (!rewriter) {
    rewriter = compileHtmlHeadOgRewriter(html);
    if (compiledHtmlHeadRewriterCache.size >= MAX_COMPILED_HEAD_REWRITERS) {
      const oldestKey = compiledHtmlHeadRewriterCache.keys().next().value;
      if (oldestKey !== undefined) {
        compiledHtmlHeadRewriterCache.delete(oldestKey);
      }
    }
    compiledHtmlHeadRewriterCache.set(html, rewriter);
  }
  return rewriter(headTagsBlock);
}
