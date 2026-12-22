import { assertSafeUrl } from '../../runtime/http.js';
import { cleanHtmlText, collapseWhitespace, loadHtml, resolveSafeUrlAgainst } from '../../runtime/parse.js';
import {
  detectBotChallengeHtml,
  hasMagicPrefix,
  JPEG_MAGIC,
  looksLikeHtmlBuffer,
  PDF_MAGIC,
  PNG_MAGIC,
} from '../../runtime/primitives.js';
import {
  GRPL_DETAIL_TYPES,
  GRPL_INTERACTIVE_AUTH_ACTION,
  GRPL_ORIGIN,
  GRPL_URL_POLICY,
  type GrplDetailType,
  GrplError,
  type GrplMediaKind,
  type GrplMediaRepresentation,
  type GrplObjectDetail,
  type GrplSearchItem,
  type GrplSearchParams,
  type GrplSearchResult,
  type GrplSearchType,
} from './types.js';

const DETAIL_PATH_RE = /\/(?:index\.php\/)?Detail\/(objects|publications|collections|entities)\/(\d+)/i;

export function assertAllowedGrplUrl(rawUrl: string): URL {
  try {
    return assertSafeUrl(rawUrl, GRPL_URL_POLICY);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new GrplError('UNSUPPORTED_HOST', detail, { exitCode: 2, requiresInteractiveHuman: false });
  }
}

export function detectGrplBanGate(url: string, html: string): boolean {
  if (/\/Ban\/(?:confirm|verify)\b/i.test(url)) {
    return true;
  }
  const sample = html.slice(0, 16_384).toLowerCase();
  return (
    sample.includes('id="bancaptcha"') ||
    sample.includes("id='bancaptcha'") ||
    sample.includes('/ban/verify') ||
    sample.includes('/ban/confirm')
  );
}

export function detectGrplCloudflareChallenge(options: {
  readonly status?: number | undefined;
  readonly cfMitigated?: string | null | undefined;
  readonly html: string;
}): boolean {
  if ((options.cfMitigated ?? '').trim().toLowerCase() === 'challenge') {
    return true;
  }
  const sample = options.html.slice(0, 16_384).toLowerCase();
  const hasCfMarker =
    sample.includes('challenges.cloudflare.com') ||
    sample.includes('<title>just a moment...</title>') ||
    sample.includes('cf-browser-verification') ||
    sample.includes('cf-turnstile') ||
    sample.includes('_cf_chl_opt') ||
    sample.includes('attention required! | cloudflare');
  if (hasCfMarker) {
    return true;
  }
  if (options.status === 403 && (sample.includes('cloudflare') || detectBotChallengeHtml(sample))) {
    return true;
  }
  return false;
}

export function assertGrplNotGated(options: {
  readonly url: string;
  readonly html: string;
  readonly status?: number | undefined;
  readonly cfMitigated?: string | null | undefined;
}): void {
  if (detectGrplBanGate(options.url, options.html)) {
    throw new GrplError(
      'BAN_GATE_ACTIVE',
      `GRPL Digital Collections returned the CollectiveAccess /Ban/confirm verification gate at ${options.url}. Complete verification in a real visible browser via \`kinloom grpl auth\` (Kinloom never bypasses CAPTCHAs).`,
      {
        exitCode: 1,
        requiresInteractiveHuman: true,
        actionRequired: GRPL_INTERACTIVE_AUTH_ACTION,
        status: options.status,
      }
    );
  }
  if (
    detectGrplCloudflareChallenge({
      status: options.status,
      cfMitigated: options.cfMitigated,
      html: options.html,
    })
  ) {
    throw new GrplError(
      'CLOUDFLARE_CHALLENGE',
      `GRPL Digital Collections returned a Cloudflare anti-bot challenge (HTTP ${options.status ?? 403}) at ${options.url}. Complete verification in Chrome and run \`kinloom grpl auth --cdp-url auto\`.`,
      {
        exitCode: 1,
        requiresInteractiveHuman: true,
        actionRequired: GRPL_INTERACTIVE_AUTH_ACTION,
        status: options.status ?? 403,
      }
    );
  }
}

export function isGrplPageAuthenticated(url: string, html: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.hostname.toLowerCase() !== 'digital.grpl.org') {
    return false;
  }
  if (detectGrplBanGate(url, html) || detectGrplCloudflareChallenge({ html })) {
    return false;
  }
  const sample = html.toLowerCase();
  return (
    sample.includes('caadvancedsearch') ||
    sample.includes('pawtucket') ||
    sample.includes('digital.grpl.org') ||
    sample.includes('/detail/objects/') ||
    sample.includes('grand rapids public library')
  );
}

function escapeCaQueryTerm(raw: string): string {
  return raw.replaceAll('"', '').trim();
}

export function buildGrplSearchExpression(params: {
  readonly query?: string | undefined;
  readonly title?: string | undefined;
  readonly idno?: string | undefined;
  readonly date?: string | undefined;
  readonly collection?: string | undefined;
}): string {
  const parts: string[] = [];
  const base = params.query?.trim();
  if (base) {
    parts.push(base);
  }
  if (params.title?.trim()) {
    parts.push(`ca_objects.preferred_labels:"${escapeCaQueryTerm(params.title)}"`);
  }
  if (params.idno?.trim()) {
    parts.push(`ca_objects.idno:"${escapeCaQueryTerm(params.idno)}"`);
  }
  if (params.date?.trim()) {
    parts.push(`ca_objects.dates:"${escapeCaQueryTerm(params.date)}"`);
  }
  if (params.collection?.trim()) {
    parts.push(`ca_collections.preferred_labels:"${escapeCaQueryTerm(params.collection)}"`);
  }
  return parts.join(' AND ');
}

export function buildGrplSearchUrl(params: {
  readonly query?: string | undefined;
  readonly type: GrplSearchType;
  readonly title?: string | undefined;
  readonly idno?: string | undefined;
  readonly date?: string | undefined;
  readonly collection?: string | undefined;
  readonly page?: number | undefined;
}): string {
  const expr = buildGrplSearchExpression(params);
  if (!expr) {
    throw new GrplError(
      'INVALID_ARGUMENT',
      'Provide a search query or at least one filter (--title, --idno, --date, --collection).',
      { exitCode: 2, requiresInteractiveHuman: false }
    );
  }
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pathByType: Readonly<Record<GrplSearchType, string>> = {
    objects: '/Search/objects',
    publications: '/Search/publications',
    collections: '/Search/collections',
    entities: '/Search/entities',
    multi: '/MultiSearch/Index',
  };
  const url = new URL(pathByType[params.type], GRPL_ORIGIN);
  url.searchParams.set('search', expr);
  if (page > 1) {
    url.searchParams.set('page', String(page));
  }
  return url.toString();
}

export function parseGrplObjectTarget(
  rawTarget: string,
  defaultType: GrplDetailType = 'objects'
): { readonly objectId: string; readonly recordType: GrplDetailType; readonly detailUrl: string } {
  const trimmed = rawTarget.trim();
  if (!trimmed) {
    throw new GrplError('INVALID_ARGUMENT', 'Provide a GRPL object ID or digital.grpl.org Detail URL.', {
      exitCode: 2,
      requiresInteractiveHuman: false,
    });
  }
  if (/^\d+$/.test(trimmed)) {
    return {
      objectId: trimmed,
      recordType: defaultType,
      detailUrl: `${GRPL_ORIGIN}/Detail/${defaultType}/${trimmed}`,
    };
  }
  const parsed = assertAllowedGrplUrl(trimmed);
  const match = DETAIL_PATH_RE.exec(parsed.pathname);
  if (!match?.[1] || !match[2]) {
    throw new GrplError(
      'INVALID_ARGUMENT',
      `Could not parse a GRPL Detail ID from '${rawTarget}'. Expected a numeric ID or https://digital.grpl.org/Detail/<type>/<id>.`,
      { exitCode: 2, requiresInteractiveHuman: false }
    );
  }
  const rawType = match[1].toLowerCase();
  const recordType = GRPL_DETAIL_TYPES.find((candidate) => candidate === rawType) ?? defaultType;
  const objectId = match[2];
  return {
    objectId,
    recordType,
    detailUrl: `${GRPL_ORIGIN}/Detail/${recordType}/${objectId}`,
  };
}

function parseResultCountText(text: string): number | null {
  const showingMatch = /showing\s+\d[\d,]*\s*(?:-|to|–)\s*\d[\d,]*\s+of\s+(\d[\d,]*)/i.exec(text);
  if (showingMatch?.[1]) {
    return Number.parseInt(showingMatch[1].replaceAll(',', ''), 10);
  }
  const totalMatch =
    /\b(\d[\d,]*)\s+(?:results?|items?|objects?|publications?|collections?|entities)\b/i.exec(text);
  if (totalMatch?.[1]) {
    return Number.parseInt(totalMatch[1].replaceAll(',', ''), 10);
  }
  return null;
}

function normalizeDetailType(raw: string | undefined, fallback: GrplDetailType): GrplDetailType {
  const lower = (raw ?? '').toLowerCase();
  return GRPL_DETAIL_TYPES.find((t) => t === lower) ?? fallback;
}

export function parseGrplSearchHtml(
  html: string,
  params: GrplSearchParams,
  searchUrl: string
): GrplSearchResult {
  assertGrplNotGated({ url: searchUrl, html });
  const $ = loadHtml(html);
  const fallbackType: GrplDetailType = params.type === 'multi' ? 'objects' : params.type;
  const items: GrplSearchItem[] = [];
  const seenKeys = new Set<string>();

  const tileSelectors = [
    '.bResultItem',
    '.bResultListItem',
    '.multisearchResult',
    '.bResultItemCol',
    '.resultContent',
  ];
  const tiles = $(tileSelectors.join(', '));

  const extractTile = (
    container: ReturnType<typeof $>,
    anchor: ReturnType<typeof $>
  ): GrplSearchItem | null => {
    const href = anchor.attr('href');
    const resolved = resolveSafeUrlAgainst(href, GRPL_ORIGIN);
    if (!resolved) {
      return null;
    }
    const detailMatch = DETAIL_PATH_RE.exec(new URL(resolved).pathname);
    if (!detailMatch?.[1] || !detailMatch[2]) {
      return null;
    }
    const recordType = normalizeDetailType(detailMatch[1], fallbackType);
    const objectId = detailMatch[2];
    const dedupeKey = `${recordType}:${objectId}`;
    if (seenKeys.has(dedupeKey)) {
      return null;
    }
    seenKeys.add(dedupeKey);

    const titleCandidate =
      collapseWhitespace(container.find('.bResultItemText a, .resultTitle, h4, h3').first().text()) ||
      collapseWhitespace(anchor.text()) ||
      collapseWhitespace(anchor.attr('title') ?? '') ||
      `GRPL ${recordType.slice(0, -1)} ${objectId}`;

    const idnoText =
      collapseWhitespace(container.find('.bResultItemIdno, .idno, small.idno').first().text()) || null;
    const dateText = collapseWhitespace(container.find('.bResultItemDate, .date').first().text()) || null;
    const collectionText =
      collapseWhitespace(container.find('.bResultItemCollection, .collection').first().text()) || null;

    const imgSrc =
      container.find('img').first().attr('src') || container.find('img').first().attr('data-src');
    const thumbnailUrl = resolveSafeUrlAgainst(imgSrc, GRPL_ORIGIN);

    return {
      objectId,
      recordType,
      title: titleCandidate,
      identifier: idnoText,
      date: dateText,
      collection: collectionText,
      detailUrl: `${GRPL_ORIGIN}/Detail/${recordType}/${objectId}`,
      thumbnailUrl,
    };
  };

  tiles.each((_idx, el) => {
    if (items.length >= params.limit) {
      return;
    }
    const container = $(el);
    const anchor = container.find('a[href*="/Detail/"]').first();
    if (anchor.length === 0) {
      return;
    }
    const parsed = extractTile(container, anchor);
    if (parsed) {
      items.push(parsed);
    }
  });

  if (items.length === 0) {
    $('a[href*="/Detail/"]').each((_idx, el) => {
      if (items.length >= params.limit) {
        return;
      }
      const anchor = $(el);
      const parsed = extractTile(anchor.parent(), anchor);
      if (parsed) {
        items.push(parsed);
      }
    });
  }

  const headerText = collapseWhitespace(
    $('.bResultCount, .searchCount, .multisearchFullResults, h1, h2, .resultsHeader').text()
  );
  const parsedCount =
    parseResultCountText(headerText) ??
    parseResultCountText(cleanHtmlText(html, { stripScriptsAndStyles: true }));
  const resultCount = parsedCount !== null ? Math.max(parsedCount, items.length) : items.length;

  const nextAnchor = $(
    'a.jscroll-next, a[rel="next"], .pagination a.next, a[aria-label="Next"], a:contains("Next")'
  ).first();
  const nextPageHref = nextAnchor.attr('href');
  const nextPageUrl =
    nextPageHref && !nextPageHref.startsWith('#') ? resolveSafeUrlAgainst(nextPageHref, searchUrl) : null;
  const hasNextPage =
    Boolean(nextPageUrl) ||
    (parsedCount !== null && parsedCount > params.page * items.length && items.length > 0);

  return {
    ok: true,
    source: 'grpl',
    type: params.type,
    query: buildGrplSearchExpression(params),
    page: params.page,
    resultCount,
    returned: items.length,
    hasNextPage,
    nextPageUrl,
    searchUrl,
    items,
  };
}

function classifyMediaKind(
  url: string,
  label: string | null
): { kind: GrplMediaKind; mimeHint: string | null } {
  const lowerUrl = url.toLowerCase();
  const lowerLabel = (label ?? '').toLowerCase();
  if (lowerUrl.includes('/iiif/') || lowerUrl.endsWith('/manifest') || lowerUrl.endsWith('info.json')) {
    return { kind: 'iiif', mimeHint: 'application/json' };
  }
  if (lowerUrl.endsWith('.pdf') || lowerLabel.includes('pdf')) {
    return { kind: 'pdf', mimeHint: 'application/pdf' };
  }
  if (lowerUrl.includes('downloadrepresentation') || lowerUrl.includes('/download/')) {
    return { kind: 'download', mimeHint: null };
  }
  if (lowerUrl.endsWith('.tif') || lowerUrl.endsWith('.tiff')) {
    return { kind: 'image', mimeHint: 'image/tiff' };
  }
  if (lowerUrl.endsWith('.png')) {
    return { kind: 'image', mimeHint: 'image/png' };
  }
  return { kind: 'image', mimeHint: 'image/jpeg' };
}

function extractRepresentationId(url: string): string | null {
  const match = /representation_id\/(\d+)/i.exec(url);
  return match?.[1] ?? null;
}

export function parseGrplDetailHtml(
  html: string,
  target: { readonly objectId: string; readonly recordType: GrplDetailType; readonly detailUrl: string }
): GrplObjectDetail {
  assertGrplNotGated({ url: target.detailUrl, html });
  const $ = loadHtml(html);

  const title =
    collapseWhitespace($('.detailTitle, h1, h4.detailHeading').first().text()) ||
    collapseWhitespace($('meta[property="og:title"]').attr('content') ?? '') ||
    collapseWhitespace($('title').text())
      .replace(/\s*[-|:]\s*Grand Rapids Public Library.*$/i, '')
      .trim() ||
    `GRPL ${target.recordType.slice(0, -1)} ${target.objectId}`;

  const fields: Record<string, string[]> = {};
  const addField = (rawLabel: string, rawValue: string): void => {
    const label = collapseWhitespace(rawLabel).replace(/:+$/, '');
    const value = collapseWhitespace(rawValue);
    if (!label || !value) {
      return;
    }
    const existing = fields[label] ?? [];
    if (!existing.includes(value)) {
      existing.push(value);
      fields[label] = existing;
    }
  };

  $('.unit').each((_idx, el) => {
    const unit = $(el);
    const labelEl = unit.find('h6, label, .detailLabel, strong').first();
    const label = collapseWhitespace(labelEl.text());
    if (!label) {
      return;
    }
    const cloned = unit.clone();
    cloned.find('h6, label, .detailLabel, strong').first().remove();
    const value = collapseWhitespace(cloned.text());
    addField(label, value);
  });

  $('dl').each((_idx, dl) => {
    $(dl)
      .find('dt')
      .each((_dtIdx, dt) => {
        const label = collapseWhitespace($(dt).text());
        const dd = $(dt).next('dd');
        if (dd.length > 0) {
          addField(label, collapseWhitespace(dd.text()));
        }
      });
  });

  const collectMatchingFields = (patterns: readonly RegExp[]): string[] => {
    const out: string[] = [];
    for (const [label, values] of Object.entries(fields)) {
      if (patterns.some((re) => re.test(label))) {
        for (const val of values) {
          if (!out.includes(val)) {
            out.push(val);
          }
        }
      }
    }
    return out;
  };

  const identifier =
    collectMatchingFields([/^(?:identifier|idno|object\s*id|call\s*number|local\s*identifier)$/i])[0] ?? null;
  const dates = collectMatchingFields([/\bdate\b/i, /^coverage$/i]);
  const descriptionParts = collectMatchingFields([/description|scope\s+and\s+content|summary|abstract/i]);
  const description = descriptionParts.length > 0 ? descriptionParts.join('\n\n') : null;
  const hierarchy: string[] = [];
  $('.detailHierarchy a, .breadcrumb a, nav[aria-label="breadcrumb"] a').each((_idx, el) => {
    const label = collapseWhitespace($(el).text());
    if (label && !hierarchy.includes(label)) {
      hierarchy.push(label);
    }
  });
  const collectionField = collectMatchingFields([/^collection$|^part\s+of$|^series$/i]);
  for (const col of collectionField) {
    if (!hierarchy.includes(col)) {
      hierarchy.push(col);
    }
  }
  const collection = collectionField[0] ?? hierarchy[0] ?? null;
  const physicalNotes = collectMatchingFields([/box|folder|container|physical|extent|location|format/i]);
  const subjects = collectMatchingFields([/subject|topic|keyword|genre|people|place/i]);
  const rights = collectMatchingFields([/rights|copyright|reproduction|use|license/i])[0] ?? null;

  const media: GrplMediaRepresentation[] = [];
  const seenMediaUrls = new Set<string>();
  const addMedia = (rawHref: string | undefined, label: string | null): void => {
    const resolved = resolveSafeUrlAgainst(rawHref, target.detailUrl);
    if (!resolved || seenMediaUrls.has(resolved)) {
      return;
    }
    const parsedUrl = new URL(resolved);
    if (!parsedUrl.hostname.toLowerCase().endsWith('grpl.org')) {
      return;
    }
    seenMediaUrls.add(resolved);
    const { kind, mimeHint } = classifyMediaKind(resolved, label);
    media.push({
      url: resolved,
      kind,
      label: label ? collapseWhitespace(label) : null,
      representationId: extractRepresentationId(resolved),
      mimeHint,
    });
  };

  $(
    'a[href*="DownloadRepresentation"], a[href*="/media/"], a[href*="/iiif/"], a[href$=".pdf"], a[href$=".jpg"], a[href$=".jpeg"], a[href$=".png"], a[href$=".tif"], a[href$=".tiff"]'
  ).each((_idx, el) => {
    const anchor = $(el);
    const label = collapseWhitespace(anchor.text()) || anchor.attr('title') || null;
    addMedia(anchor.attr('href'), label);
  });

  $('img[src*="/media/"]').each((_idx, el) => {
    const img = $(el);
    const src = img.attr('src');
    if (src && !/icon|logo|spacer/i.test(src)) {
      addMedia(src, img.attr('alt') ?? null);
    }
  });

  const iiifManifestRe = /https?:\/\/digital\.grpl\.org\/[^\s"'<>]*iiif[^\s"'<>]*/gi;
  let iiifMatch: RegExpExecArray | null = iiifManifestRe.exec(html);
  while (iiifMatch !== null) {
    addMedia(iiifMatch[0], 'IIIF manifest');
    iiifMatch = iiifManifestRe.exec(html);
  }

  return {
    ok: true,
    source: 'grpl',
    objectId: target.objectId,
    recordType: target.recordType,
    title,
    identifier,
    dates,
    description,
    collection,
    hierarchy,
    physicalNotes,
    subjects,
    rights,
    detailUrl: target.detailUrl,
    fields,
    media,
  };
}

const TIFF_LE_MAGIC = Buffer.from([0x49, 0x49, 0x2a, 0x00]);
const TIFF_BE_MAGIC = Buffer.from([0x4d, 0x4d, 0x00, 0x2a]);
const GIF87_MAGIC = Buffer.from('GIF87a', 'ascii');
const GIF89_MAGIC = Buffer.from('GIF89a', 'ascii');

export interface DetectedArchivalMedia {
  readonly format: 'jpeg' | 'png' | 'tiff' | 'pdf' | 'gif' | 'webp';
  readonly ext: '.jpg' | '.png' | '.tif' | '.pdf' | '.gif' | '.webp';
  readonly contentType: string;
}

export function detectArchivalMediaMagic(bytes: Uint8Array): DetectedArchivalMedia | null {
  if (bytes.byteLength < 4 || looksLikeHtmlBuffer(bytes)) {
    return null;
  }
  if (hasMagicPrefix(bytes, JPEG_MAGIC)) {
    return { format: 'jpeg', ext: '.jpg', contentType: 'image/jpeg' };
  }
  if (hasMagicPrefix(bytes, PNG_MAGIC)) {
    return { format: 'png', ext: '.png', contentType: 'image/png' };
  }
  if (hasMagicPrefix(bytes, TIFF_LE_MAGIC) || hasMagicPrefix(bytes, TIFF_BE_MAGIC)) {
    return { format: 'tiff', ext: '.tif', contentType: 'image/tiff' };
  }
  if (hasMagicPrefix(bytes, PDF_MAGIC)) {
    return { format: 'pdf', ext: '.pdf', contentType: 'application/pdf' };
  }
  if (hasMagicPrefix(bytes, GIF87_MAGIC) || hasMagicPrefix(bytes, GIF89_MAGIC)) {
    return { format: 'gif', ext: '.gif', contentType: 'image/gif' };
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { format: 'webp', ext: '.webp', contentType: 'image/webp' };
  }
  return null;
}

export function sanitizeGrplFilename(params: {
  readonly objectId: string;
  readonly recordType: GrplDetailType;
  readonly index: number;
  readonly ext: string;
}): string {
  const safeId = params.objectId.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
  const suffix = params.index > 1 ? `-${params.index}` : '';
  return `grpl-${params.recordType}-${safeId}${suffix}${params.ext}`;
}
