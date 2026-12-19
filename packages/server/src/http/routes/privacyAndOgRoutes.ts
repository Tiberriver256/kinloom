import {
  type AssetHandler,
  type CallerPrincipal,
  type Clock,
  type EntityReadStore,
  formatDeceasedLifespan,
  formatEvidenceTabLabel,
  getMediaPersonIds,
  isOgPersonRedacted,
  KINLOOM_OG_DIMENSIONS,
  type KinloomSiteConfig,
  type MediaItem,
  type MediaStore,
  type OgStoryMetadataInput,
  type Place,
  type RawPerson,
  renderOgCardSvg,
  resolveAllowedOgBranch,
  resolveAllowedOgEra,
  resolveBrandSpec,
  resolveRouteOgMetadata,
  type StoredMediaObject,
  safeParseEntityPayload,
} from '@kinloom/core';
import { z } from 'zod';
import { KinloomHttpError } from '../../errors.js';
import { sanitizeNextPath } from '../../services/authService.js';
import { isSafeRelativeMediaKey, matchesMagicBytesForMime } from '../../services/mediaService.js';
import { enforceCsrfOrigin, requireMinRole } from '../authMiddleware.js';
import type { ServerPrivacyDisclosure } from '../documentContributions.js';
import { type HttpRouteHandler, jsonResponse, readJsonBody } from '../httpPrimitives.js';
import {
  lookupOgPersonEntity,
  lookupOgPlaceEntity,
  type OgEntityStore,
  resolvePluginOgContentForRoute,
  resolveSafeStoryForOg,
  sanitizeOgBranchValue,
  sanitizeOgEraValue,
  sanitizeOgEvidenceTab,
  sanitizeOgQueryValue,
  sanitizeOgYearValue,
} from '../ogContentResolvers.js';
import { hasPrivateArchiveViewerAccess } from '../ogHeadRewrite.js';
import {
  isWellFormedOgPreviewKey,
  OG_PREVIEW_QUERY_PARAM,
  ogPreviewTargetToSearchParams,
  resolveOgPreviewTargetForPath,
  signOgPreviewKey,
  verifyOgPreviewKey,
} from '../ogPreviewKey.js';
import type {
  KinloomServerPlugin,
  KinloomServerPorts,
  OgImageCache,
  OgImageRasterizer,
  ResolvedPluginOgContent,
} from '../pluginLifecycle.js';
import { applySecurityHeaders } from '../securityHeaders.js';

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const DEFAULT_ZERO_TRACKER_BULLET =
  'This archive embeds zero tracking pixels or behavioral analytics trackers.';

export const MAX_OG_VIGNETTE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_OG_RASTERIZE_TIMEOUT_MS = 5_000;
export const PUBLIC_OG_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';
export const PRIVATE_OG_CACHE_CONTROL = 'private, no-store';

// Restrict to raster formats that @resvg/resvg-wasm can decode cleanly (WebP renders blank in resvg).
const ALLOWED_VIGNETTE_MIMES = new Set(['image/jpeg', 'image/png']);

export interface RenderPrivacyPolicyOptions {
  readonly mode?: 'private' | 'public' | undefined;
  readonly disclosures?: readonly ServerPrivacyDisclosure[] | undefined;
}

function formatFamilyAudience(rawFamilyName: string): string {
  const trimmed = rawFamilyName.trim();
  if (!trimmed || trimmed.toLowerCase() === 'family') {
    return 'the family';
  }
  let base = trimmed;
  if (base.toLowerCase().endsWith('family') && base.length > 'family'.length) {
    const beforeSuffix = base.slice(0, -'family'.length);
    const trimmedBefore = beforeSuffix.trimEnd();
    if (trimmedBefore.length < beforeSuffix.length) {
      base = trimmedBefore;
    }
  }
  if (!base || base.toLowerCase() === 'family') {
    return 'the family';
  }
  return `the ${base} family`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderAnalyticsPrivacyBullets(disclosures?: readonly ServerPrivacyDisclosure[]): string {
  if (!disclosures || disclosures.length === 0) {
    return `      <li>${DEFAULT_ZERO_TRACKER_BULLET}</li>`;
  }
  const replacesZeroClaim = disclosures.some((item) => item.replacesZeroAnalyticsClaim === true);
  const items: string[] = [];
  if (!replacesZeroClaim) {
    items.push(`      <li>${DEFAULT_ZERO_TRACKER_BULLET}</li>`);
  }
  for (const disclosure of disclosures) {
    items.push(`      <li>${escapeHtml(disclosure.summary)}</li>`);
  }
  return items.join('\n');
}

export function renderPrivacyPolicyHtml(
  siteConfig: KinloomSiteConfig,
  options?: RenderPrivacyPolicyOptions
): string {
  const mode = options?.mode ?? 'private';
  const isPublic = mode === 'public';
  const title = escapeHtml(siteConfig.site.title);
  const familyAudience = escapeHtml(formatFamilyAudience(siteConfig.site.familyName));
  const footerCredit = escapeHtml(siteConfig.site.footerCredit || 'Built with Kinloom');
  const accent =
    siteConfig.theme?.accent && HEX_COLOR_PATTERN.test(siteConfig.theme.accent)
      ? siteConfig.theme.accent
      : '#1B2A41';
  const analyticsBullets = renderAnalyticsPrivacyBullets(options?.disclosures);
  const leadParagraph = isPublic
    ? `${title} is a non-commercial, public family history archive maintained for ${familyAudience}.`
    : `${title} is a non-commercial, private family history archive maintained for members of ${familyAudience}.`;
  const signInSectionHtml = isPublic
    ? `    <p>Published historical records, photographs, and family narratives in the archive are open to read without creating an account or signing in.</p>
    <p>Invited family editors and administrators may sign in using Google or a one-time email sign-in link. When you sign in, we store only your email address and display name to verify your identity, keep your session active, and attribute edits made to family records.</p>`
    : `    <p>Access to this archive is restricted to invited family members and administrators. When you sign in with Google or a one-time email sign-in link, this archive stores only your email address and display name.</p>
    <p>We use this information solely to verify your identity, maintain your session cookie, and attribute historical record edits or notes inside the archive.</p>`;
  const accountRemovalParagraph = isPublic
    ? 'If you would like to request account removal, revoke an active sign-in session, or correct your personal information, please contact the archive administrator directly.'
    : 'To request account deletion, session revocation, or corrections to personal information, contact the archive administrator who provided your invitation.';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Privacy Policy | ${title}</title>
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#F5EFE2" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#171614" media="(prefers-color-scheme: dark)">
  <link rel="icon" href="/favicon.ico" sizes="48x48">
  <link rel="icon" type="image/svg+xml" media="(prefers-color-scheme: light)" href="/favicon-light.svg">
  <link rel="icon" type="image/svg+xml" media="(prefers-color-scheme: dark)" href="/favicon-dark.svg">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <style>
    :root {
      color-scheme: light dark;
      --paper: #F5EFE2;
      --card: #FCF9F2;
      --ink: #1B2A41;
      --muted: #554E45;
      --rule: #D6CEBE;
      --accent: ${accent};
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --paper: #171614;
        --card: #1F1D1A;
        --ink: #EDE6D9;
        --muted: #BDB3A3;
        --rule: #3D3832;
        --accent: #D89C56;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 2.5rem 1.25rem 4rem;
      background: var(--paper);
      color: var(--ink);
      font-family: Georgia, "Iowan Old Style", "Palatino Linotype", serif;
      line-height: 1.65;
    }
    main {
      max-width: 44rem;
      margin: 0 auto;
      padding: 2.5rem 2.25rem;
      background: var(--card);
      border: 1px solid var(--rule);
      border-radius: 6px;
    }
    .kicker {
      margin: 0 0 0.5rem;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 0.78rem;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--accent);
    }
    h1 {
      margin: 0 0 0.75rem;
      font-size: 2rem;
      line-height: 1.2;
      color: var(--ink);
    }
    .lead {
      margin: 0 0 2rem;
      color: var(--muted);
      font-size: 1.05rem;
    }
    h2 {
      margin: 1.75rem 0 0.5rem;
      padding-top: 1.25rem;
      border-top: 1px solid var(--rule);
      font-size: 1.15rem;
      color: var(--ink);
    }
    p { margin: 0 0 0.9rem; }
    ul { margin: 0.5rem 0 1rem; padding-left: 1.35rem; }
    li { margin-bottom: 0.45rem; }
    footer {
      margin-top: 2rem;
      padding-top: 1.25rem;
      border-top: 1px solid var(--rule);
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.5rem 1rem;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 0.88rem;
      color: var(--muted);
    }
    a { color: var(--accent); }
    @media (max-width: 600px) {
      main { padding: 1.75rem 1.25rem; }
      h1 { font-size: 1.6rem; }
    }
  </style>
</head>
<body>
  <main>
    <p class="kicker">${title}</p>
    <h1>Privacy Policy</h1>
    <p class="lead">${leadParagraph}</p>

    <h2>Information Used for Sign-In</h2>
${signInSectionHtml}

    <h2>Protection of Living Relatives</h2>
    <p>Living relatives are automatically protected under a two-tier privacy rule. Public archives, public link previews, and public books redact all living people.</p>
    <p>Authenticated private family archives and private-edition family books may include living relatives’ first and last name, birth year, and kinship links only, with zero biographies, portraits, document scans, or addresses.</p>

    <h2>No Advertising or Third-Party Sharing</h2>
    <ul>
      <li>This archive serves zero advertisements.</li>
${analyticsBullets}
      <li>Your email address, display name, and family records are never sold, rented, or shared with third-party data brokers.</li>
    </ul>

    <h2>Account Removal and Questions</h2>
    <p>${accountRemovalParagraph}</p>

    <footer>
      <a href="/">Return to ${title}</a>
      <span>${footerCredit}</span>
    </footer>
  </main>
</body>
</html>
`;
}

type ParsedDynamicOgPath =
  | { readonly kind: 'site'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'tree'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'map'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'kinship'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'time'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'evidence'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'places'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'stories'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'recipes'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'books'; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'person'; readonly id: string; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'place'; readonly id: string; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'story'; readonly slug: string; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'recipe'; readonly slug: string; readonly ext: 'png' | 'svg' };

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

const STATIC_OG_PATH_MAP: Readonly<Record<string, ParsedDynamicOgPath>> = {
  '/og/site.png': { kind: 'site', ext: 'png' },
  '/og/site.svg': { kind: 'site', ext: 'svg' },
  '/og/tree.png': { kind: 'tree', ext: 'png' },
  '/og/tree.svg': { kind: 'tree', ext: 'svg' },
  '/og/map.png': { kind: 'map', ext: 'png' },
  '/og/map.svg': { kind: 'map', ext: 'svg' },
  '/og/kinship.png': { kind: 'kinship', ext: 'png' },
  '/og/kinship.svg': { kind: 'kinship', ext: 'svg' },
  '/og/time.png': { kind: 'time', ext: 'png' },
  '/og/time.svg': { kind: 'time', ext: 'svg' },
  '/og/evidence.png': { kind: 'evidence', ext: 'png' },
  '/og/evidence.svg': { kind: 'evidence', ext: 'svg' },
  '/og/places.png': { kind: 'places', ext: 'png' },
  '/og/places.svg': { kind: 'places', ext: 'svg' },
  '/og/stories.png': { kind: 'stories', ext: 'png' },
  '/og/stories.svg': { kind: 'stories', ext: 'svg' },
  '/og/recipes.png': { kind: 'recipes', ext: 'png' },
  '/og/recipes.svg': { kind: 'recipes', ext: 'svg' },
  '/og/books.png': { kind: 'books', ext: 'png' },
  '/og/books.svg': { kind: 'books', ext: 'svg' },
};

function parseDynamicOgPath(pathname: string): ParsedDynamicOgPath | null {
  const staticMatch = STATIC_OG_PATH_MAP[pathname];
  if (staticMatch) {
    return staticMatch;
  }

  const personMatch = pathname.match(/^\/og\/person\/([^/]+)\.(png|svg)$/);
  if (personMatch?.[1] && (personMatch[2] === 'png' || personMatch[2] === 'svg')) {
    return { kind: 'person', id: safeDecode(personMatch[1]), ext: personMatch[2] };
  }

  const placeMatch = pathname.match(/^\/og\/place\/([^/]+)\.(png|svg)$/);
  if (placeMatch?.[1] && (placeMatch[2] === 'png' || placeMatch[2] === 'svg')) {
    return { kind: 'place', id: safeDecode(placeMatch[1]), ext: placeMatch[2] };
  }

  const storyMatch = pathname.match(/^\/og\/story\/([^/]+)\.(png|svg)$/);
  if (storyMatch?.[1] && (storyMatch[2] === 'png' || storyMatch[2] === 'svg')) {
    return { kind: 'story', slug: safeDecode(storyMatch[1]), ext: storyMatch[2] };
  }

  const recipeMatch = pathname.match(/^\/og\/recipe\/([^/]+)\.(png|svg)$/);
  if (recipeMatch?.[1] && (recipeMatch[2] === 'png' || recipeMatch[2] === 'svg')) {
    return { kind: 'recipe', slug: safeDecode(recipeMatch[1]), ext: recipeMatch[2] };
  }

  return null;
}

function toCanonicalPngPath(parsed: ParsedDynamicOgPath): string {
  switch (parsed.kind) {
    case 'site':
      return '/og/site.png';
    case 'tree':
      return '/og/tree.png';
    case 'map':
      return '/og/map.png';
    case 'kinship':
      return '/og/kinship.png';
    case 'time':
      return '/og/time.png';
    case 'evidence':
      return '/og/evidence.png';
    case 'places':
      return '/og/places.png';
    case 'stories':
      return '/og/stories.png';
    case 'recipes':
      return '/og/recipes.png';
    case 'books':
      return '/og/books.png';
    case 'person':
      return `/og/person/${encodeURIComponent(parsed.id)}.png`;
    case 'place':
      return `/og/place/${encodeURIComponent(parsed.id)}.png`;
    case 'story':
      return `/og/story/${encodeURIComponent(parsed.slug)}.png`;
    case 'recipe':
      return `/og/recipe/${encodeURIComponent(parsed.slug)}.png`;
  }
}

function fnv1aHex64(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

const MAX_CACHE_SEGMENT_LENGTH = 64;

function normalizeBoundedCacheSegment(raw: string): string {
  const encoded = encodeURIComponent(raw);
  if (encoded.length <= MAX_CACHE_SEGMENT_LENGTH) {
    return encoded;
  }
  return `h-${fnv1aHex64(raw)}`;
}

function computeNormalizedOgQueryHash(
  kind: ParsedDynamicOgPath['kind'],
  siteConfig: KinloomSiteConfig,
  searchParams?: URLSearchParams
): string | null {
  if (!searchParams) {
    return null;
  }
  const entries: Array<readonly [string, string]> = [];
  if (kind === 'tree') {
    const branch = sanitizeOgBranchValue(searchParams.get('branch'), siteConfig);
    const focus = sanitizeOgQueryValue(searchParams.get('focus'));
    if (branch) entries.push(['branch', branch]);
    if (focus) entries.push(['focus', focus]);
  } else if (kind === 'map') {
    const era = sanitizeOgEraValue(searchParams.get('era'), siteConfig);
    const person = sanitizeOgQueryValue(searchParams.get('person'));
    const place = sanitizeOgQueryValue(searchParams.get('place'));
    const year = sanitizeOgYearValue(searchParams.get('year'));
    if (era) entries.push(['era', era]);
    if (person) entries.push(['person', person]);
    if (place) entries.push(['place', place]);
    if (year) entries.push(['year', year]);
  } else if (kind === 'kinship') {
    const from = sanitizeOgQueryValue(searchParams.get('from'));
    const to = sanitizeOgQueryValue(searchParams.get('to'));
    if (from) entries.push(['from', from]);
    if (to) entries.push(['to', to]);
  } else if (kind === 'time') {
    const era = sanitizeOgEraValue(searchParams.get('era'), siteConfig);
    const year = sanitizeOgYearValue(searchParams.get('year'));
    if (era) entries.push(['era', era]);
    if (year) entries.push(['year', year]);
  } else if (kind === 'evidence') {
    const tab = sanitizeOgEvidenceTab(searchParams.get('tab'));
    if (tab) entries.push(['tab', tab]);
  }

  if (entries.length === 0) {
    return null;
  }
  const params = new URLSearchParams();
  for (const [k, v] of entries) {
    params.set(k, v);
  }
  return `q-${fnv1aHex64(params.toString())}`;
}

export function computeOgBrandConfigHash(siteConfig: KinloomSiteConfig): string {
  const input = JSON.stringify({
    site: siteConfig.site,
    theme: siteConfig.theme,
    brand: siteConfig.brand,
    privacy: siteConfig.privacy,
  });
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const BASE64_ASCII_TABLE = new TextEncoder().encode(
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
);
const ASCII_DECODER = new TextDecoder('ascii');

type Uint8ArrayWithToBase64 = Uint8Array & { toBase64?: () => string };

export function bytesToBase64(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  if (len === 0) {
    return '';
  }

  const maybeToBase64 = (bytes as Uint8ArrayWithToBase64).toBase64;
  if (typeof maybeToBase64 === 'function') {
    return maybeToBase64.call(bytes);
  }

  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, len).toString('base64');
  }

  const fullLen = len - (len % 3);
  const out = new Uint8Array(Math.ceil(len / 3) * 4);
  let outIdx = 0;

  for (let i = 0; i < fullLen; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out[outIdx++] = BASE64_ASCII_TABLE[(triple >>> 18) & 0x3f] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(triple >>> 12) & 0x3f] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(triple >>> 6) & 0x3f] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[triple & 0x3f] ?? 0;
  }

  const rem = len - fullLen;
  if (rem === 1) {
    const b0 = bytes[fullLen] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(b0 >>> 2) & 0x3f] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(b0 & 0x03) << 4] ?? 0;
    out[outIdx++] = 0x3d; // '='
    out[outIdx++] = 0x3d; // '='
  } else if (rem === 2) {
    const b0 = bytes[fullLen] ?? 0;
    const b1 = bytes[fullLen + 1] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(b0 >>> 2) & 0x3f] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[((b0 & 0x03) << 4) | (b1 >>> 4)] ?? 0;
    out[outIdx++] = BASE64_ASCII_TABLE[(b1 & 0x0f) << 2] ?? 0;
    out[outIdx++] = 0x3d; // '='
  }

  return ASCII_DECODER.decode(out);
}

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

const PORTRAIT_VIGNETTE_PROBE_BATCH_SIZE = 4;

function normalizeVignetteCandidateKeys(candidateUrl: string | null | undefined): readonly string[] | null {
  if (!candidateUrl) {
    return null;
  }
  const trimmed = candidateUrl.trim();
  if (
    !trimmed ||
    trimmed.includes('://') ||
    trimmed.startsWith('//') ||
    trimmed.includes(':') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return null;
  }
  const normalized = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed;
  if (!isSafeRelativeMediaKey(normalized)) {
    return null;
  }
  return normalized.startsWith('media/') || normalized.startsWith('sources/')
    ? [normalized]
    : [`media/${normalized}`, normalized];
}

async function cancelStoredMediaObject(obj: StoredMediaObject | null | undefined): Promise<void> {
  if (!obj) {
    return;
  }
  await obj.body.cancel().catch(() => undefined);
}

async function tryDecodeVignetteObject(
  obj: StoredMediaObject,
  maxBytes: number
): Promise<string | undefined> {
  const normalizedMime = obj.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_VIGNETTE_MIMES.has(normalizedMime) || obj.sizeBytes <= 0 || obj.sizeBytes > maxBytes) {
    await cancelStoredMediaObject(obj);
    return undefined;
  }
  const bytes = await readStreamWithLimit(obj.body, maxBytes);
  if (!bytes || bytes.byteLength === 0) {
    return undefined;
  }
  if (!matchesMagicBytesForMime(normalizedMime, bytes)) {
    return undefined;
  }
  return `data:${normalizedMime};base64,${bytesToBase64(bytes)}`;
}

async function resolveFirstValidVignetteFromCandidates(
  candidates: readonly (readonly string[])[],
  mediaStore: MediaStore,
  maxBytes: number
): Promise<string | undefined> {
  for (let start = 0; start < candidates.length; start += PORTRAIT_VIGNETTE_PROBE_BATCH_SIZE) {
    const batch = candidates.slice(start, start + PORTRAIT_VIGNETTE_PROBE_BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map((keys) => Promise.all(keys.map((key) => mediaStore.get(key))))
    );

    let winner: string | undefined;
    let processedCount = 0;
    try {
      for (let i = 0; i < batchResults.length; i += 1) {
        processedCount = i + 1;
        const candidateObjects = batchResults[i] ?? [];
        if (winner !== undefined) {
          await Promise.all(candidateObjects.map((obj) => cancelStoredMediaObject(obj)));
          continue;
        }
        let firstObj: StoredMediaObject | null = null;
        const nonWinning: StoredMediaObject[] = [];
        for (const obj of candidateObjects) {
          if (firstObj === null && obj !== null) {
            firstObj = obj;
          } else if (obj !== null) {
            nonWinning.push(obj);
          }
        }
        if (nonWinning.length > 0) {
          await Promise.all(nonWinning.map((obj) => cancelStoredMediaObject(obj)));
        }
        if (firstObj !== null) {
          winner = await tryDecodeVignetteObject(firstObj, maxBytes);
        }
      }
    } finally {
      if (processedCount < batchResults.length) {
        const remaining = batchResults.slice(processedCount).flat();
        await Promise.all(remaining.map((obj) => cancelStoredMediaObject(obj)));
      }
    }

    if (winner !== undefined) {
      return winner;
    }
  }
  return undefined;
}

/**
 * Resolves a local `mediaStore` portrait or place photo as a base64 data URI.
 * Strictly blocks external URLs (SSRF prevention), validates relative keys, verifies
 * image magic bytes, restricts to resvg-decodable raster formats (JPEG/PNG), and
 * enforces a 2 MiB size cap by default.
 */
export async function resolveVignetteDataUri(
  candidateUrl: string | null | undefined,
  mediaStore?: MediaStore,
  maxBytes: number = MAX_OG_VIGNETTE_BYTES
): Promise<string | undefined> {
  if (!mediaStore) {
    return undefined;
  }
  const candidateKeys = normalizeVignetteCandidateKeys(candidateUrl);
  if (!candidateKeys) {
    return undefined;
  }
  return resolveFirstValidVignetteFromCandidates([candidateKeys], mediaStore, maxBytes);
}

async function listSafePortraitMediaForDeceasedPerson(
  personId: string,
  repository: OgEntityStore
): Promise<readonly MediaItem[]> {
  let rawMedia: readonly MediaItem[] = [];
  if (typeof repository.listPortraitMediaForPerson === 'function') {
    rawMedia = await repository.listPortraitMediaForPerson(personId);
  } else if (typeof repository.loadActiveSnapshot === 'function') {
    const snapshot = await repository.loadActiveSnapshot();
    const matched: MediaItem[] = [];
    for (const row of snapshot.entities) {
      if (row.entity_type !== 'media' || row.deleted_at !== null) {
        continue;
      }
      const parsed = safeParseEntityPayload('media', row.data);
      if (
        parsed.success &&
        parsed.data.kind === 'portrait' &&
        getMediaPersonIds(parsed.data).includes(personId)
      ) {
        matched.push(parsed.data);
      }
    }
    rawMedia = matched;
  }

  if (rawMedia.length === 0) {
    return [];
  }

  const livingIds =
    typeof repository.getLivingPersonIds === 'function' ? await repository.getLivingPersonIds() : null;
  if (!livingIds || livingIds.size === 0) {
    return rawMedia;
  }

  return rawMedia.filter((item) => !getMediaPersonIds(item).some((pid) => livingIds.has(pid)));
}

/**
 * Resolves the first resvg-decodable portrait vignette for a confirmed-deceased person across
 * `[person.thumb_url, person.portrait_url, ...linkedPortraitMediaUrls]` (deduplicated).
 */
async function resolvePersonPortraitVignetteDataUri(
  person: RawPerson,
  repository: OgEntityStore,
  mediaStore?: MediaStore,
  maxBytes: number = MAX_OG_VIGNETTE_BYTES
): Promise<string | undefined> {
  if (!mediaStore) {
    return undefined;
  }

  const tried = new Set<string>();
  const collectCandidateKeySets = (
    rawCandidates: readonly (string | null | undefined)[]
  ): Array<readonly string[]> => {
    const keySets: Array<readonly string[]> = [];
    for (const rawCandidate of rawCandidates) {
      const trimmed = rawCandidate?.trim();
      if (!trimmed || tried.has(trimmed)) {
        continue;
      }
      tried.add(trimmed);
      const keys = normalizeVignetteCandidateKeys(trimmed);
      if (keys) {
        keySets.push(keys);
      }
    }
    return keySets;
  };

  const directKeySets = collectCandidateKeySets([person.thumb_url, person.portrait_url]);
  if (directKeySets.length > 0) {
    const resolvedDirect = await resolveFirstValidVignetteFromCandidates(directKeySets, mediaStore, maxBytes);
    if (resolvedDirect) {
      return resolvedDirect;
    }
  }

  const linkedMedia = await listSafePortraitMediaForDeceasedPerson(person.id, repository);
  const linkedRawCandidates: Array<string | null | undefined> = [];
  for (const item of linkedMedia) {
    linkedRawCandidates.push(item.thumb_file, item.file);
  }
  const linkedKeySets = collectCandidateKeySets(linkedRawCandidates);
  if (linkedKeySets.length > 0) {
    return resolveFirstValidVignetteFromCandidates(linkedKeySets, mediaStore, maxBytes);
  }

  return undefined;
}

function formatPlaceTypeBadge(placeType: Place['place_type']): string {
  switch (placeType) {
    case 'country':
      return 'Country';
    case 'state':
      return 'State';
    case 'county':
      return 'County';
    case 'town':
      return 'Town & Settlement';
    case 'homestead':
      return 'Homestead';
  }
}

export interface DynamicOgRequestOptions {
  readonly pathname: string;
  readonly searchParams?: URLSearchParams | undefined;
  readonly origin?: string | undefined;
  readonly headOnly: boolean;
  readonly isSecure: boolean;
  readonly mode?: 'private' | 'public' | undefined;
  readonly principal?: CallerPrincipal | undefined;
  readonly ogPreviewKey?: string | null | undefined;
  readonly sessionSecret?: string | undefined;
  readonly previousSessionSecret?: string | undefined;
  readonly siteConfig: KinloomSiteConfig;
  readonly repository: OgEntityStore & Partial<Pick<EntityReadStore, 'getHeadRevisionId'>>;
  readonly mediaStore?: MediaStore | undefined;
  readonly assetHandler?: AssetHandler | undefined;
  readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  readonly ogImageCache?: OgImageCache | undefined;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
  readonly clock?: Clock | undefined;
  readonly rasterizeTimeoutMs?: number | undefined;
}

async function rasterizeSvgWithTimeout(
  rasterizer: OgImageRasterizer,
  svg: string,
  timeoutMs: number
): Promise<Uint8Array> {
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_OG_RASTERIZE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`OG image rasterization timed out after ${effectiveTimeoutMs}ms`));
    }, effectiveTimeoutMs);
  });
  try {
    return await Promise.race([
      rasterizer.rasterizeSvgToPng(svg, {
        width: KINLOOM_OG_DIMENSIONS.width,
        height: KINLOOM_OG_DIMENSIONS.height,
      }),
      timeoutPromise,
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function buildPngResponse(params: {
  bytes: Uint8Array;
  headOnly: boolean;
  isSecure: boolean;
  cacheControl: string;
  cacheHeader?: 'hit' | 'miss' | 'bypass';
}): Response {
  const headers: Record<string, string> = {
    'content-type': 'image/png',
    'content-length': String(params.bytes.byteLength),
    'cache-control': params.cacheControl,
    'referrer-policy': 'same-origin',
  };
  if (params.cacheHeader) {
    headers['x-kinloom-og-cache'] = params.cacheHeader;
  }
  const body = params.headOnly ? null : new Uint8Array(params.bytes).buffer;
  return applySecurityHeaders(
    new Response(body, {
      status: 200,
      headers,
    }),
    { isSecure: params.isSecure }
  );
}

function buildPrivateForbiddenOgResponse(headOnly: boolean, isSecure: boolean): Response {
  return applySecurityHeaders(
    new Response(
      headOnly ? null : JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Authentication required.' } }),
      {
        status: 403,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': PRIVATE_OG_CACHE_CONTROL,
          'referrer-policy': 'same-origin',
        },
      }
    ),
    { isSecure }
  );
}

async function buildFallbackOgPngResponse(params: {
  assetHandler?: AssetHandler | undefined;
  origin: string;
  headOnly: boolean;
  isSecure: boolean;
  cacheControl: string;
  fallbackReason?: string | undefined;
}): Promise<Response> {
  if (params.assetHandler) {
    try {
      const assetUrl = new URL('/og-default.png', params.origin);
      const assetRes = await params.assetHandler.fetch(
        new Request(assetUrl.toString(), { method: params.headOnly ? 'HEAD' : 'GET' })
      );
      const contentType = assetRes.headers.get('content-type')?.toLowerCase() ?? '';
      if (assetRes.ok && contentType.includes('image/png')) {
        const headers = new Headers(assetRes.headers);
        headers.set('content-type', 'image/png');
        headers.set('cache-control', params.cacheControl);
        headers.set('referrer-policy', 'same-origin');
        if (params.fallbackReason) {
          headers.set('x-kinloom-og-fallback', params.fallbackReason);
        }
        return applySecurityHeaders(
          new Response(params.headOnly ? null : assetRes.body, {
            status: 200,
            headers,
          }),
          { isSecure: params.isSecure }
        );
      }
      await assetRes.body?.cancel().catch(() => undefined);
    } catch {
      // Fall through to redirect fallback below.
    }
  }

  return applySecurityHeaders(
    new Response(null, {
      status: 302,
      headers: {
        location: '/og-default.png',
        'cache-control': 'no-store',
        'referrer-policy': 'same-origin',
        ...(params.fallbackReason ? { 'x-kinloom-og-fallback': params.fallbackReason } : {}),
      },
    }),
    { isSecure: params.isSecure }
  );
}

function renderSiteCardSvg(siteConfig: KinloomSiteConfig): string {
  const spec = resolveBrandSpec(siteConfig);
  return renderOgCardSvg({
    title: spec.title,
    subtitle: spec.subtitle,
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

function renderGenericRecipesCardSvg(siteConfig: KinloomSiteConfig): string {
  const spec = resolveBrandSpec(siteConfig);
  return renderOgCardSvg({
    kicker: spec.title,
    title: 'Family Recipes',
    subtitle: 'Heirloom family recipes and kitchen stories',
    metadataLine: spec.metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
}

function toOgTargetPathname(parsed: Exclude<ParsedDynamicOgPath, { readonly kind: 'site' }>): string {
  switch (parsed.kind) {
    case 'person':
      return `/person/${encodeURIComponent(parsed.id)}`;
    case 'place':
      return `/place/${encodeURIComponent(parsed.id)}`;
    case 'story':
      return `/stories/${encodeURIComponent(parsed.slug)}`;
    case 'recipe':
      return `/recipes/${encodeURIComponent(parsed.slug)}`;
    case 'tree':
    case 'map':
    case 'kinship':
    case 'time':
    case 'evidence':
    case 'places':
    case 'stories':
    case 'recipes':
    case 'books':
      return `/${parsed.kind}`;
  }
}

function formatOgBranchCardTitle(label: string): string {
  return /\bbranch$/i.test(label) ? label : `${label} Branch`;
}

/**
 * Renders privacy-safe dynamic 1200x630 Open Graph PNG cards for:
 *   - GET /og/site.png (public even on private archives)
 *   - GET /og/person/:id.png (strictly falls back to site OG card if living or not found; gated on private archives)
 *   - GET /og/place/:id.png, /og/places.png (gated on private archives)
 *   - GET /og/story/:slug.png, /og/stories.png (redacts living-person stories to site card; gated on private archives)
 *   - GET /og/recipe/:slug.png, /og/recipes.png (redacts living attribution, embeds local cover vignette; gated on private archives)
 *   - GET /og/time.png, /og/evidence.png, /og/tree.png, /og/map.png, /og/kinship.png (with allowlisted query params; gated on private archives)
 *
 * Legacy `/og/*.svg` requests redirect (301) to `.png` only when `mode === 'public'` and return `404`
 * when `mode === 'private'` so legacy bookmarks cannot bypass the private gate.
 *
 * Returns null if the pathname does not match an OG route.
 */
export async function handleDynamicOgRequest(options: DynamicOgRequestOptions): Promise<Response | null> {
  const {
    pathname,
    searchParams,
    headOnly,
    isSecure,
    siteConfig,
    repository,
    mediaStore,
    assetHandler,
    ogImageRasterizer,
    ogImageCache,
    plugins,
    ports,
    waitUntil,
    clock,
    rasterizeTimeoutMs = DEFAULT_OG_RASTERIZE_TIMEOUT_MS,
  } = options;
  const mode = options.mode ?? 'private';
  const origin = options.origin ?? 'https://archive.example.test';
  const parsed = parseDynamicOgPath(pathname);
  if (!parsed) {
    return null;
  }

  // Legacy .svg compatibility: redirect only on public archives, 404 on private archives.
  if (parsed.ext === 'svg') {
    if (mode === 'public') {
      return applySecurityHeaders(
        new Response(null, {
          status: 301,
          headers: {
            location: toCanonicalPngPath(parsed),
            'cache-control': 'public, max-age=3600',
            'referrer-policy': 'same-origin',
          },
        }),
        { isSecure }
      );
    }
    return applySecurityHeaders(
      new Response(headOnly ? null : 'Not Found', {
        status: 404,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': PRIVATE_OG_CACHE_CONTROL,
          'referrer-policy': 'same-origin',
        },
      }),
      { isSecure }
    );
  }

  const isPublicSiteCard = parsed.kind === 'site';
  const isPrivateModeNonSite = mode === 'private' && !isPublicSiteCard;
  let prefetchedPerson: RawPerson | null | undefined;
  let prefetchedPlace: Place | null | undefined;
  let prefetchedStory: OgStoryMetadataInput | null | undefined;
  let prefetchedRecipe: ResolvedPluginOgContent | null | undefined;
  let verifiedTargetSearchParams: URLSearchParams | undefined;
  let authorizedOnlyViaSignedKey = false;

  if (isPrivateModeNonSite) {
    const principal: CallerPrincipal = options.principal ?? { kind: 'anonymous' };
    if (!hasPrivateArchiveViewerAccess(principal)) {
      const secret = options.sessionSecret;
      if (!secret || !isWellFormedOgPreviewKey(options.ogPreviewKey)) {
        return buildPrivateForbiddenOgResponse(headOnly, isSecure);
      }

      const resolved = await resolveOgPreviewTargetForPath({
        pathname: toOgTargetPathname(parsed),
        searchParams,
        entityStore: repository,
        siteConfig,
        clock,
        assetHandler,
        origin,
        plugins,
        ports,
        mode,
      });
      if (resolved.status !== 'eligible') {
        return buildPrivateForbiddenOgResponse(headOnly, isSecure);
      }
      const valid = await verifyOgPreviewKey({
        key: options.ogPreviewKey,
        target: resolved.target,
        sessionSecret: secret,
        previousSessionSecret: options.previousSessionSecret,
      });
      if (!valid) {
        return buildPrivateForbiddenOgResponse(headOnly, isSecure);
      }
      prefetchedPerson = resolved.person;
      prefetchedPlace = resolved.place;
      prefetchedStory = resolved.story;
      prefetchedRecipe = resolved.pluginRecipe;
      verifiedTargetSearchParams = ogPreviewTargetToSearchParams(resolved.target);
      authorizedOnlyViaSignedKey = true;
    }
  }

  // Signed private preview keys scope strictly to verified canonical target fields, never raw request params.
  const effectiveSearchParams = authorizedOnlyViaSignedKey ? verifiedTargetSearchParams : searchParams;
  const cacheControl = isPrivateModeNonSite ? PRIVATE_OG_CACHE_CONTROL : PUBLIC_OG_CACHE_CONTROL;
  const canUseSharedCache = !isPrivateModeNonSite && Boolean(ogImageCache);

  let cacheKey: string | null = null;
  if (canUseSharedCache && ogImageCache) {
    const headRev = repository.getHeadRevisionId ? await repository.getHeadRevisionId() : 0;
    const brandHash = computeOgBrandConfigHash(siteConfig);
    const routeSegment =
      parsed.kind === 'person' || parsed.kind === 'place'
        ? `${parsed.kind}/${normalizeBoundedCacheSegment(parsed.id)}`
        : parsed.kind === 'story' || parsed.kind === 'recipe'
          ? `${parsed.kind}/${normalizeBoundedCacheSegment(parsed.slug)}`
          : parsed.kind;
    const queryHash = computeNormalizedOgQueryHash(parsed.kind, siteConfig, effectiveSearchParams);
    const querySuffix = queryHash ? `-${queryHash}` : '';
    cacheKey = `og/v1/${routeSegment}/r${headRev}-${brandHash}${querySuffix}.png`;

    let cached: Uint8Array | null = null;
    try {
      cached = await ogImageCache.get(cacheKey, waitUntil ? { waitUntil } : undefined);
    } catch {
      // Cache read failure should never fail the OG image response.
      cached = null;
    }
    if (cached) {
      return buildPngResponse({
        bytes: cached,
        headOnly,
        isSecure,
        cacheControl,
        cacheHeader: 'hit',
      });
    }
  }

  if (!ogImageRasterizer) {
    return buildFallbackOgPngResponse({
      assetHandler,
      origin,
      headOnly,
      isSecure,
      cacheControl,
      fallbackReason: 'missing-rasterizer',
    });
  }

  const spec = resolveBrandSpec(siteConfig);
  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
  const defaultMetaLine = spec.metadataLine;
  let svg: string;
  let renderSvgWithoutVignette: (() => string) | null = null;

  if (parsed.kind === 'site') {
    svg = renderSiteCardSvg(siteConfig);
  } else if (parsed.kind === 'tree') {
    const focusParam = sanitizeOgQueryValue(effectiveSearchParams?.get('focus'));
    const allowedBranch = resolveAllowedOgBranch(effectiveSearchParams?.get('branch'), siteConfig);
    const focusPerson = focusParam ? await lookupOgPersonEntity(repository, focusParam) : null;
    const focusRedacted = Boolean(
      focusPerson && isOgPersonRedacted(focusPerson, siteConfig.privacy, refYear)
    );
    if (focusPerson && !focusRedacted) {
      const displayName = focusPerson.full_name.trim() || 'Historical Person';
      const lifespan = formatDeceasedLifespan(focusPerson);
      const subtitle = allowedBranch
        ? `${lifespan} · ${allowedBranch.label} branch`
        : `${lifespan} · Interactive family pedigree`;
      svg = renderOgCardSvg({
        kicker: `${spec.title} · Family Tree`,
        title: displayName,
        subtitle,
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      });
    } else if (allowedBranch && !focusRedacted) {
      svg = renderOgCardSvg({
        kicker: spec.title,
        title: formatOgBranchCardTitle(allowedBranch.label),
        subtitle: 'Interactive pedigree and lineage explorer',
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      });
    } else {
      svg = renderOgCardSvg({
        kicker: spec.title,
        title: 'Family Tree',
        subtitle: 'Interactive pedigree and lineage explorer',
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      });
    }
  } else if (parsed.kind === 'map') {
    const personParam = sanitizeOgQueryValue(effectiveSearchParams?.get('person'));
    const placeParam = sanitizeOgQueryValue(effectiveSearchParams?.get('place'));
    const allowedEra = resolveAllowedOgEra(effectiveSearchParams?.get('era'), siteConfig);
    const yearParam = sanitizeOgYearValue(effectiveSearchParams?.get('year'));
    const [mapPerson, mapPlace] = await Promise.all([
      personParam ? lookupOgPersonEntity(repository, personParam) : Promise.resolve(null),
      placeParam ? lookupOgPlaceEntity(repository, placeParam) : Promise.resolve(null),
    ]);
    const personRedacted = Boolean(mapPerson && isOgPersonRedacted(mapPerson, siteConfig.privacy, refYear));
    if (personRedacted) {
      svg = renderOgCardSvg({
        kicker: spec.title,
        title: 'Migration Map',
        subtitle: 'Geographic places and family journeys',
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      });
    } else if (mapPerson) {
      const displayName = mapPerson.full_name.trim() || 'Historical Person';
      const detailParts = [yearParam, allowedEra?.label].filter(Boolean).join(' · ');
      svg = renderOgCardSvg({
        kicker: `${spec.title} · Migration Map`,
        title: displayName,
        subtitle: detailParts
          ? `Geographic journey · ${detailParts}`
          : 'Geographic places and recorded journeys',
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      });
    } else if (mapPlace) {
      const placeName = mapPlace.full_name.trim() || mapPlace.name.trim() || 'Historical Place';
      svg = renderOgCardSvg({
        kicker: `${spec.title} · Migration Map`,
        title: placeName,
        subtitle: mapPlace.summary?.trim() || 'Geographic places and surrounding settlements',
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      });
    } else if (yearParam || allowedEra) {
      const filterLabel = [yearParam, allowedEra?.label].filter(Boolean).join(' · ');
      svg = renderOgCardSvg({
        kicker: spec.title,
        title: `Migration Map · ${filterLabel}`,
        subtitle: 'Geographic places and family journeys',
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      });
    } else {
      svg = renderOgCardSvg({
        kicker: spec.title,
        title: 'Migration Map',
        subtitle: 'Geographic places and family journeys',
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      });
    }
  } else if (parsed.kind === 'kinship') {
    const fromParam = sanitizeOgQueryValue(effectiveSearchParams?.get('from'));
    const toParam = sanitizeOgQueryValue(effectiveSearchParams?.get('to'));
    const [fromPerson, toPerson] = await Promise.all([
      fromParam ? lookupOgPersonEntity(repository, fromParam) : Promise.resolve(null),
      toParam ? lookupOgPersonEntity(repository, toParam) : Promise.resolve(null),
    ]);
    const anyRedacted = Boolean(
      (fromPerson && isOgPersonRedacted(fromPerson, siteConfig.privacy, refYear)) ||
        (toPerson && isOgPersonRedacted(toPerson, siteConfig.privacy, refYear))
    );
    if (!anyRedacted && fromPerson && toPerson) {
      const fromName = fromPerson.full_name.trim() || 'Historical Person';
      const toName = toPerson.full_name.trim() || 'Historical Person';
      svg = renderOgCardSvg({
        kicker: `${spec.title} · Kinship Finder`,
        title: `${fromName} & ${toName}`,
        subtitle: 'Shared ancestry and family relationship path',
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      });
    } else {
      svg = renderOgCardSvg({
        kicker: spec.title,
        title: 'Kinship Finder',
        subtitle: 'Explore family relationships and shared ancestry',
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      });
    }
  } else if (parsed.kind === 'time') {
    const yearParam = sanitizeOgYearValue(effectiveSearchParams?.get('year'));
    const allowedEra = resolveAllowedOgEra(effectiveSearchParams?.get('era'), siteConfig);
    const title = yearParam
      ? `Historical Snapshot ${yearParam}`
      : allowedEra
        ? `Historical Snapshot · ${allowedEra.label}`
        : 'Historical Snapshot';
    const subtitle = yearParam
      ? `Family archive snapshot for the year ${yearParam}`
      : allowedEra
        ? `Family archive snapshot for ${allowedEra.label}`
        : 'Explore family history across time';
    svg = renderOgCardSvg({
      kicker: spec.title,
      title,
      subtitle,
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  } else if (parsed.kind === 'evidence') {
    const tabParam = sanitizeOgEvidenceTab(effectiveSearchParams?.get('tab'));
    const tabLabel = formatEvidenceTabLabel(tabParam);
    svg = renderOgCardSvg({
      kicker: spec.title,
      title: tabLabel ? `Evidence Registry · ${tabLabel}` : 'Evidence Registry',
      subtitle: tabLabel
        ? `${tabLabel} in the archival evidence registry`
        : 'Original sources, preserved discrepancies, and archival scans',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  } else if (parsed.kind === 'places') {
    svg = renderOgCardSvg({
      kicker: spec.title,
      title: 'Places',
      subtitle: 'Geographic gazetteer and historical places',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  } else if (parsed.kind === 'stories') {
    svg = renderOgCardSvg({
      kicker: spec.title,
      title: 'Family Stories',
      subtitle: 'Illustrated narratives and family stories',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  } else if (parsed.kind === 'story') {
    const story =
      prefetchedStory !== undefined
        ? prefetchedStory
        : await (async () => {
            const resolvedStory = await resolveSafeStoryForOg({
              slug: parsed.slug,
              assetHandler,
              origin,
              entityStore: repository,
              siteConfig,
              referenceYear: refYear,
            });
            return resolvedStory.status === 'ok' ? resolvedStory.story : null;
          })();
    if (!story) {
      svg = renderSiteCardSvg(siteConfig);
    } else {
      const storyTitle = story.title.trim() || 'Family Story';
      const subtitle = story.summary?.trim() || 'Illustrated family narrative';
      svg = renderOgCardSvg({
        kicker: `${spec.title} · Story`,
        title: storyTitle,
        subtitle,
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
      });
    }
  } else if (parsed.kind === 'recipes') {
    svg = renderGenericRecipesCardSvg(siteConfig);
  } else if (parsed.kind === 'books') {
    svg = renderOgCardSvg({
      kicker: spec.title,
      title: 'Family Book',
      subtitle: 'Read or download archival family book editions',
      metadataLine: defaultMetaLine,
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  } else if (parsed.kind === 'recipe') {
    const resolvedRecipe =
      prefetchedRecipe !== undefined
        ? prefetchedRecipe
        : await resolvePluginOgContentForRoute({
            kind: 'recipe',
            slug: parsed.slug,
            plugins,
            ports,
            siteConfig,
            mode,
            clock,
          });
    if (!resolvedRecipe || resolvedRecipe.attributedPersonRedacted) {
      svg = renderGenericRecipesCardSvg(siteConfig);
    } else {
      let attributedPersonRedacted = false;
      let safeAttribution = resolvedRecipe.attributedPersonName?.trim() || null;
      const attributedPerson =
        resolvedRecipe.attributedPerson ??
        (resolvedRecipe.attributedPersonId
          ? await lookupOgPersonEntity(repository, resolvedRecipe.attributedPersonId)
          : null);
      if (attributedPerson && isOgPersonRedacted(attributedPerson, siteConfig.privacy, refYear)) {
        attributedPersonRedacted = true;
        safeAttribution = null;
      }
      if (attributedPersonRedacted) {
        svg = renderGenericRecipesCardSvg(siteConfig);
      } else {
        const recipeTitle = resolvedRecipe.title.trim() || 'Family Recipe';
        const summary = resolvedRecipe.summary?.trim();
        const subtitle = summary
          ? summary
          : safeAttribution
            ? `Heirloom recipe from ${safeAttribution}`
            : 'Heirloom family recipe';
        const vignetteDataUri = await resolveVignetteDataUri(resolvedRecipe.coverMediaKey, mediaStore);
        const recipeMeta =
          [
            summary && safeAttribution ? `From ${safeAttribution}` : null,
            resolvedRecipe.sourceEra?.trim() || null,
            resolvedRecipe.course?.trim() || null,
          ]
            .filter(Boolean)
            .join(' · ') || defaultMetaLine;
        const baseCardOptions = {
          kicker: `${spec.title} · Family Recipe`,
          title: recipeTitle,
          subtitle,
          metadataLine: recipeMeta,
          footerCredit: spec.footerCredit,
          surface: spec.surface,
          accent: spec.accent,
          vignetteAlign: 'center' as const,
        };
        svg = renderOgCardSvg({
          ...baseCardOptions,
          ...(vignetteDataUri ? { vignetteDataUri } : {}),
        });
        if (vignetteDataUri) {
          renderSvgWithoutVignette = () => renderOgCardSvg(baseCardOptions);
        }
      }
    }
  } else if (parsed.kind === 'place') {
    const place =
      prefetchedPlace !== undefined ? prefetchedPlace : await lookupOgPlaceEntity(repository, parsed.id);
    if (!place) {
      svg = renderSiteCardSvg(siteConfig);
    } else {
      const placeName = place.full_name.trim() || place.name.trim() || 'Historical Place';
      const hasSummary = Boolean(place.summary?.trim());
      const subtitle = place.summary?.trim() || `${place.place_type} in ${spec.title}`;
      const vignetteDataUri = await resolveVignetteDataUri(place.photo_url, mediaStore);
      const baseCardOptions = {
        kicker: spec.title,
        title: placeName,
        subtitle,
        metadataLine: hasSummary ? formatPlaceTypeBadge(place.place_type) : defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
        vignetteAlign: 'center' as const,
      };
      svg = renderOgCardSvg({
        ...baseCardOptions,
        ...(vignetteDataUri ? { vignetteDataUri } : {}),
      });
      if (vignetteDataUri) {
        renderSvgWithoutVignette = () => renderOgCardSvg(baseCardOptions);
      }
    }
  } else {
    const person =
      prefetchedPerson !== undefined ? prefetchedPerson : await lookupOgPersonEntity(repository, parsed.id);
    const ogMeta = resolveRouteOgMetadata({
      siteConfig,
      route: { kind: 'person', id: parsed.id },
      person,
      ...(refYear !== undefined ? { referenceYear: refYear } : {}),
    });

    // Living or missing people strictly render the generic site-level OG card without portraits
    if (!person || ogMeta.redacted) {
      svg = renderSiteCardSvg(siteConfig);
    } else {
      const lifespan = formatDeceasedLifespan(person);
      const vignetteDataUri = await resolvePersonPortraitVignetteDataUri(person, repository, mediaStore);
      const baseCardOptions = {
        kicker: spec.title,
        title: person.full_name.trim() || 'Historical Person',
        subtitle: lifespan,
        metadataLine: defaultMetaLine,
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
        vignetteAlign: 'top' as const,
      };
      svg = renderOgCardSvg({
        ...baseCardOptions,
        ...(vignetteDataUri ? { vignetteDataUri } : {}),
      });
      if (vignetteDataUri) {
        renderSvgWithoutVignette = () => renderOgCardSvg(baseCardOptions);
      }
    }
  }

  let pngBytes: Uint8Array;
  try {
    pngBytes = await rasterizeSvgWithTimeout(ogImageRasterizer, svg, rasterizeTimeoutMs);
    if (pngBytes.byteLength > KINLOOM_OG_DIMENSIONS.recommendedMaxBytes && renderSvgWithoutVignette) {
      pngBytes = await rasterizeSvgWithTimeout(
        ogImageRasterizer,
        renderSvgWithoutVignette(),
        rasterizeTimeoutMs
      );
    }
  } catch {
    return buildFallbackOgPngResponse({
      assetHandler,
      origin,
      headOnly,
      isSecure,
      cacheControl,
    });
  }

  if (canUseSharedCache && ogImageCache && cacheKey) {
    try {
      await ogImageCache.put(cacheKey, pngBytes, waitUntil ? { waitUntil } : undefined);
    } catch {
      // Cache write failure should never fail the OG image response.
    }
  }

  return buildPngResponse({
    bytes: pngBytes,
    headOnly,
    isSecure,
    cacheControl,
    cacheHeader: canUseSharedCache ? 'miss' : 'bypass',
  });
}

export interface PrivacyAndOgRouteHandlerDeps {
  readonly siteConfig: KinloomSiteConfig;
  readonly entityStore: OgEntityStore & Partial<Pick<EntityReadStore, 'getHeadRevisionId'>>;
  readonly clock: Clock;
  readonly mode?: 'private' | 'public' | undefined;
  readonly mediaStore?: MediaStore | undefined;
  readonly assetHandler?: AssetHandler | undefined;
  readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  readonly ogImageCache?: OgImageCache | undefined;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly privacyDisclosures?: readonly ServerPrivacyDisclosure[] | undefined;
}

/**
 * Pre-authentication handler serving `/privacy` and public `/og/site.png`
 * (plus public-mode `/og/site.svg` redirect). All entity and explorer-view
 * `/og/*` routes are handled after `resolveCallerPrincipal` by
 * {@link createDynamicOgRouteHandler}.
 */
export function createPrivacyAndOgRouteHandler(
  deps: PrivacyAndOgRouteHandlerDeps
): (params: {
  pathname: string;
  origin?: string | undefined;
  method: string;
  isSecure: boolean;
  waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}) => Promise<Response | null> {
  const {
    siteConfig,
    entityStore,
    clock,
    mode = 'private',
    mediaStore,
    assetHandler,
    ogImageRasterizer,
    ogImageCache,
    privacyDisclosures,
  } = deps;

  return async ({ pathname, origin, method, isSecure, waitUntil }) => {
    if (method !== 'GET' && method !== 'HEAD') {
      return null;
    }

    if (pathname === '/privacy' || pathname === '/privacy/') {
      const html = renderPrivacyPolicyHtml(siteConfig, {
        mode,
        ...(privacyDisclosures && privacyDisclosures.length > 0 ? { disclosures: privacyDisclosures } : {}),
      });
      return new Response(method === 'HEAD' ? null : html, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=3600',
          'referrer-policy': 'same-origin',
        },
      });
    }

    if (siteConfig.brand?.dynamicOg && (pathname === '/og/site.png' || pathname === '/og/site.svg')) {
      return handleDynamicOgRequest({
        pathname,
        origin,
        headOnly: method === 'HEAD',
        isSecure,
        mode,
        siteConfig,
        repository: entityStore,
        mediaStore,
        assetHandler,
        ogImageRasterizer,
        ogImageCache,
        waitUntil,
        clock,
      });
    }

    return null;
  };
}

export interface DynamicOgRouteHandlerDeps extends Omit<PrivacyAndOgRouteHandlerDeps, 'privacyDisclosures'> {
  readonly sessionSecret?: string | undefined;
  readonly previousSessionSecret?: string | undefined;
}

/**
 * Post-authentication handler for dynamic `/og/*` entity and explorer-view routes
 * (`/og/person/:id.png`, `/og/place/:id.png`, `/og/tree.png`, `/og/map.png`, `/og/kinship.png`,
 * and legacy `/og/*.svg`). Enforces the private-mode viewer gate or signed `?og=` preview key
 * after `resolveCallerPrincipal`.
 */
export function createDynamicOgRouteHandler(deps: DynamicOgRouteHandlerDeps): HttpRouteHandler {
  const {
    siteConfig,
    entityStore,
    clock,
    mode = 'private',
    mediaStore,
    assetHandler,
    ogImageRasterizer,
    ogImageCache,
    plugins,
    ports,
    sessionSecret,
    previousSessionSecret,
  } = deps;

  return async (ctx) => {
    if (ctx.method !== 'GET' && ctx.method !== 'HEAD') {
      return null;
    }
    if (!siteConfig.brand?.dynamicOg || !ctx.pathname.startsWith('/og/')) {
      return null;
    }

    return handleDynamicOgRequest({
      pathname: ctx.pathname,
      searchParams: ctx.url.searchParams,
      origin: ctx.url.origin,
      headOnly: ctx.method === 'HEAD',
      isSecure: ctx.isSecure,
      mode,
      principal: ctx.auth.principal,
      ogPreviewKey: ctx.url.searchParams.get(OG_PREVIEW_QUERY_PARAM),
      sessionSecret,
      previousSessionSecret,
      siteConfig,
      repository: entityStore,
      mediaStore,
      assetHandler,
      ogImageRasterizer,
      ogImageCache,
      plugins,
      ports,
      waitUntil: ctx.waitUntil,
      clock,
    });
  };
}

const OgPreviewKeyBodySchema = z.object({
  path: z.string().trim().min(1).max(500),
});

export interface OgPreviewKeyRouteHandlerDeps {
  readonly siteConfig: KinloomSiteConfig;
  readonly entityStore: OgEntityStore;
  readonly clock: Clock;
  readonly mode?: 'private' | 'public' | undefined;
  readonly sessionSecret: string;
  readonly assetHandler?: AssetHandler | undefined;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
}

/**
 * Mints a signed, single-target `?og=` preview key for a non-living entity, secondary route, or
 * filtered explorer route on private archives so direct share links unfurl cleanly in messaging
 * apps without bypassing auth.
 */
export function createOgPreviewKeyRouteHandler(deps: OgPreviewKeyRouteHandlerDeps): HttpRouteHandler {
  const {
    siteConfig,
    entityStore,
    clock,
    mode = 'private',
    sessionSecret,
    assetHandler,
    plugins,
    ports,
  } = deps;

  return async ({ request, url, pathname, method, auth, telemetry }) => {
    if (pathname !== '/api/og/preview-key' || method !== 'POST') {
      return null;
    }

    requireMinRole(auth.principal, 'viewer', {
      allowAgentScopes: [],
      telemetry,
      bearerRejected: auth.bearerRejected,
    });
    enforceCsrfOrigin(request, url, auth.authMethod, telemetry);

    const parsed = OgPreviewKeyBodySchema.parse(await readJsonBody(request));

    if (mode === 'public') {
      return jsonResponse({ key: null, query_param: OG_PREVIEW_QUERY_PARAM }, 200, {
        'cache-control': PRIVATE_OG_CACHE_CONTROL,
      });
    }

    const safePath = sanitizeNextPath(parsed.path);
    const targetUrl = new URL(safePath, 'https://kinloom.local');
    const resolved = await resolveOgPreviewTargetForPath({
      pathname: targetUrl.pathname,
      searchParams: targetUrl.searchParams,
      entityStore,
      siteConfig,
      clock,
      assetHandler,
      origin: url.origin,
      plugins,
      ports,
      mode,
    });

    if (resolved.status === 'living') {
      throw new KinloomHttpError(403, 'FORBIDDEN', 'OG preview keys cannot be created for living people.');
    }

    if (resolved.status !== 'eligible') {
      return jsonResponse({ key: null, query_param: OG_PREVIEW_QUERY_PARAM }, 200, {
        'cache-control': PRIVATE_OG_CACHE_CONTROL,
      });
    }

    const key = await signOgPreviewKey(resolved.target, sessionSecret);
    return jsonResponse({ key, query_param: OG_PREVIEW_QUERY_PARAM }, 200, {
      'cache-control': PRIVATE_OG_CACHE_CONTROL,
    });
  };
}
