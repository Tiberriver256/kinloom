import {
  type AssetHandler,
  type CallerPrincipal,
  type Clock,
  type EntityReadStore,
  formatDeceasedLifespan,
  KINLOOM_OG_DIMENSIONS,
  type KinloomSiteConfig,
  type MediaStore,
  type Place,
  type RawPerson,
  renderOgCardSvg,
  resolveBrandSpec,
  resolveRouteOgMetadata,
} from '@kinloom/core';
import { z } from 'zod';
import { KinloomHttpError } from '../../errors.js';
import { sanitizeNextPath } from '../../services/authService.js';
import { isSafeRelativeMediaKey, matchesMagicBytesForMime } from '../../services/mediaService.js';
import { enforceCsrfOrigin, requireMinRole } from '../authMiddleware.js';
import type { ServerPrivacyDisclosure } from '../documentContributions.js';
import { type HttpRouteHandler, jsonResponse, readJsonBody } from '../httpPrimitives.js';
import { hasPrivateArchiveViewerAccess } from '../ogHeadRewrite.js';
import {
  isPersonLivingForOg,
  isWellFormedOgPreviewKey,
  lookupActivePersonForOg,
  lookupActivePlaceForOg,
  OG_PREVIEW_QUERY_PARAM,
  resolveOgPreviewTargetForPath,
  signOgPreviewKey,
  verifyOgPreviewKey,
} from '../ogPreviewKey.js';
import type { OgImageCache, OgImageRasterizer } from '../pluginLifecycle.js';
import { applySecurityHeaders } from '../securityHeaders.js';

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const DEFAULT_ZERO_TRACKER_BULLET =
  'This archive embeds zero tracking pixels or behavioral analytics trackers.';

export const MAX_OG_VIGNETTE_BYTES = 512 * 1024;
export const DEFAULT_OG_RASTERIZE_TIMEOUT_MS = 5_000;
export const PUBLIC_OG_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';
export const PRIVATE_OG_CACHE_CONTROL = 'private, no-store';

const ALLOWED_VIGNETTE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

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
  | { readonly kind: 'person'; readonly id: string; readonly ext: 'png' | 'svg' }
  | { readonly kind: 'place'; readonly id: string; readonly ext: 'png' | 'svg' };

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseDynamicOgPath(pathname: string): ParsedDynamicOgPath | null {
  if (pathname === '/og/site.png') {
    return { kind: 'site', ext: 'png' };
  }
  if (pathname === '/og/site.svg') {
    return { kind: 'site', ext: 'svg' };
  }
  if (pathname === '/og/tree.png') {
    return { kind: 'tree', ext: 'png' };
  }
  if (pathname === '/og/tree.svg') {
    return { kind: 'tree', ext: 'svg' };
  }
  if (pathname === '/og/map.png') {
    return { kind: 'map', ext: 'png' };
  }
  if (pathname === '/og/map.svg') {
    return { kind: 'map', ext: 'svg' };
  }
  if (pathname === '/og/kinship.png') {
    return { kind: 'kinship', ext: 'png' };
  }
  if (pathname === '/og/kinship.svg') {
    return { kind: 'kinship', ext: 'svg' };
  }

  const personMatch = pathname.match(/^\/og\/person\/([^/]+)\.(png|svg)$/);
  if (personMatch?.[1] && (personMatch[2] === 'png' || personMatch[2] === 'svg')) {
    return { kind: 'person', id: safeDecode(personMatch[1]), ext: personMatch[2] };
  }

  const placeMatch = pathname.match(/^\/og\/place\/([^/]+)\.(png|svg)$/);
  if (placeMatch?.[1] && (placeMatch[2] === 'png' || placeMatch[2] === 'svg')) {
    return { kind: 'place', id: safeDecode(placeMatch[1]), ext: placeMatch[2] };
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
    case 'person':
      return `/og/person/${encodeURIComponent(parsed.id)}.png`;
    case 'place':
      return `/og/place/${encodeURIComponent(parsed.id)}.png`;
  }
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

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    let chunkStr = '';
    for (let j = 0; j < chunk.length; j += 1) {
      chunkStr += String.fromCharCode(chunk[j] ?? 0);
    }
    binary += chunkStr;
  }
  return btoa(binary);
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

/**
 * Resolves a local `mediaStore` portrait or place photo as a base64 data URI.
 * Strictly blocks external URLs (SSRF prevention), validates relative keys, verifies
 * image magic bytes, and enforces a 512 KiB size cap.
 */
export async function resolveVignetteDataUri(
  candidateUrl: string | null | undefined,
  mediaStore?: MediaStore,
  maxBytes: number = MAX_OG_VIGNETTE_BYTES
): Promise<string | undefined> {
  if (!candidateUrl || !mediaStore) {
    return undefined;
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
    return undefined;
  }

  const normalized = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed;
  if (!isSafeRelativeMediaKey(normalized)) {
    return undefined;
  }

  const candidateKeys =
    normalized.startsWith('media/') || normalized.startsWith('sources/')
      ? [normalized]
      : [`media/${normalized}`, normalized];

  for (const key of candidateKeys) {
    const obj = await mediaStore.get(key);
    if (!obj) {
      continue;
    }
    const normalizedMime = obj.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
    if (!ALLOWED_VIGNETTE_MIMES.has(normalizedMime) || obj.sizeBytes <= 0 || obj.sizeBytes > maxBytes) {
      await obj.body.cancel().catch(() => undefined);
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

  return undefined;
}

export interface DynamicOgRequestOptions {
  readonly pathname: string;
  readonly origin?: string | undefined;
  readonly headOnly: boolean;
  readonly isSecure: boolean;
  readonly mode?: 'private' | 'public' | undefined;
  readonly principal?: CallerPrincipal | undefined;
  readonly ogPreviewKey?: string | null | undefined;
  readonly sessionSecret?: string | undefined;
  readonly previousSessionSecret?: string | undefined;
  readonly siteConfig: KinloomSiteConfig;
  readonly repository: Pick<EntityReadStore, 'getEntity'> &
    Partial<Pick<EntityReadStore, 'getEntityBySlug' | 'getHeadRevisionId'>>;
  readonly mediaStore?: MediaStore | undefined;
  readonly assetHandler?: AssetHandler | undefined;
  readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  readonly ogImageCache?: OgImageCache | undefined;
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
    'cache-control': params.cacheControl,
    'referrer-policy': 'same-origin',
  };
  if (params.cacheHeader) {
    headers['x-kinloom-og-cache'] = params.cacheHeader;
  }
  const bodyBuffer = new Uint8Array(params.bytes).buffer;
  return applySecurityHeaders(
    new Response(params.headOnly ? null : bodyBuffer, {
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

/**
 * Renders privacy-safe dynamic 1200x630 Open Graph PNG cards for:
 *   - GET /og/site.png (public even on private archives)
 *   - GET /og/person/:id.png (strictly falls back to site OG card if living or not found; gated on private archives)
 *   - GET /og/place/:id.png (gated on private archives)
 *   - GET /og/tree.png, /og/map.png, /og/kinship.png (gated on private archives)
 *
 * Legacy `/og/*.svg` requests redirect (301) to `.png` only when `mode === 'public'` and return `404`
 * when `mode === 'private'` so legacy bookmarks cannot bypass the private gate.
 *
 * Returns null if the pathname does not match an OG route.
 */
export async function handleDynamicOgRequest(options: DynamicOgRequestOptions): Promise<Response | null> {
  const {
    pathname,
    headOnly,
    isSecure,
    siteConfig,
    repository,
    mediaStore,
    assetHandler,
    ogImageRasterizer,
    ogImageCache,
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

  if (isPrivateModeNonSite) {
    const principal: CallerPrincipal = options.principal ?? { kind: 'anonymous' };
    if (!hasPrivateArchiveViewerAccess(principal)) {
      const secret = options.sessionSecret;
      if (!secret || !isWellFormedOgPreviewKey(options.ogPreviewKey)) {
        return buildPrivateForbiddenOgResponse(headOnly, isSecure);
      }

      if (parsed.kind === 'person') {
        const person = await lookupActivePersonForOg(repository, parsed.id);
        if (!person || isPersonLivingForOg(person, siteConfig, clock)) {
          return buildPrivateForbiddenOgResponse(headOnly, isSecure);
        }
        const valid = await verifyOgPreviewKey({
          key: options.ogPreviewKey,
          target: { kind: 'person', id: person.id },
          sessionSecret: secret,
          previousSessionSecret: options.previousSessionSecret,
        });
        if (!valid) {
          return buildPrivateForbiddenOgResponse(headOnly, isSecure);
        }
        prefetchedPerson = person;
      } else if (parsed.kind === 'place') {
        const place = await lookupActivePlaceForOg(repository, parsed.id);
        if (!place) {
          return buildPrivateForbiddenOgResponse(headOnly, isSecure);
        }
        const valid = await verifyOgPreviewKey({
          key: options.ogPreviewKey,
          target: { kind: 'place', id: place.id },
          sessionSecret: secret,
          previousSessionSecret: options.previousSessionSecret,
        });
        if (!valid) {
          return buildPrivateForbiddenOgResponse(headOnly, isSecure);
        }
        prefetchedPlace = place;
      } else if (parsed.kind === 'tree' || parsed.kind === 'map' || parsed.kind === 'kinship') {
        const valid = await verifyOgPreviewKey({
          key: options.ogPreviewKey,
          target: { kind: parsed.kind },
          sessionSecret: secret,
          previousSessionSecret: options.previousSessionSecret,
        });
        if (!valid) {
          return buildPrivateForbiddenOgResponse(headOnly, isSecure);
        }
      }
    }
  }

  const cacheControl = isPrivateModeNonSite ? PRIVATE_OG_CACHE_CONTROL : PUBLIC_OG_CACHE_CONTROL;
  const canUseSharedCache = !isPrivateModeNonSite && Boolean(ogImageCache);

  let cacheKey: string | null = null;
  if (canUseSharedCache && ogImageCache) {
    const headRev = repository.getHeadRevisionId ? await repository.getHeadRevisionId() : 0;
    const brandHash = computeOgBrandConfigHash(siteConfig);
    const routeSegment =
      parsed.kind === 'person' || parsed.kind === 'place'
        ? `${parsed.kind}/${encodeURIComponent(parsed.id)}`
        : parsed.kind;
    cacheKey = `og/v1/${routeSegment}/r${headRev}-${brandHash}.png`;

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
  let svg: string;
  let renderSvgWithoutVignette: (() => string) | null = null;

  if (parsed.kind === 'site') {
    svg = renderSiteCardSvg(siteConfig);
  } else if (parsed.kind === 'tree') {
    svg = renderOgCardSvg({
      kicker: spec.title,
      title: 'Family Tree',
      subtitle: `Interactive pedigree and lineage explorer for ${spec.title}`,
      metadataLine: spec.metadataLine || spec.footerCredit || 'Built with Kinloom',
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  } else if (parsed.kind === 'map') {
    svg = renderOgCardSvg({
      kicker: spec.title,
      title: 'Migration Map',
      subtitle: `Geographic places and family journeys in ${spec.title}`,
      metadataLine: spec.metadataLine || spec.footerCredit || 'Built with Kinloom',
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  } else if (parsed.kind === 'kinship') {
    svg = renderOgCardSvg({
      kicker: spec.title,
      title: 'Kinship Finder',
      subtitle: `Explore family relationships across ${spec.title}`,
      metadataLine: spec.metadataLine || spec.footerCredit || 'Built with Kinloom',
      footerCredit: spec.footerCredit,
      surface: spec.surface,
      accent: spec.accent,
    });
  } else if (parsed.kind === 'place') {
    const place =
      prefetchedPlace !== undefined ? prefetchedPlace : await lookupActivePlaceForOg(repository, parsed.id);
    if (!place) {
      svg = renderSiteCardSvg(siteConfig);
    } else {
      const placeName = place.full_name.trim() || place.name.trim() || 'Historical Place';
      const subtitle = place.summary?.trim() || `${place.place_type} in ${spec.title}`;
      const vignetteDataUri = await resolveVignetteDataUri(place.photo_url, mediaStore);
      const baseCardOptions = {
        kicker: spec.title,
        title: placeName,
        subtitle,
        metadataLine: spec.footerCredit ?? 'Built with Kinloom',
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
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
      prefetchedPerson !== undefined
        ? prefetchedPerson
        : await lookupActivePersonForOg(repository, parsed.id);
    const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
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
      const portraitCandidate = person.thumb_url?.trim() || person.portrait_url?.trim() || null;
      const vignetteDataUri = await resolveVignetteDataUri(portraitCandidate, mediaStore);
      const baseCardOptions = {
        kicker: spec.title,
        title: person.full_name.trim() || 'Historical Person',
        subtitle: lifespan,
        metadataLine: spec.footerCredit ?? 'Built with Kinloom',
        footerCredit: spec.footerCredit,
        surface: spec.surface,
        accent: spec.accent,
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
  readonly entityStore: Pick<EntityReadStore, 'getEntity'> &
    Partial<Pick<EntityReadStore, 'getEntityBySlug' | 'getHeadRevisionId'>>;
  readonly clock: Clock;
  readonly mode?: 'private' | 'public' | undefined;
  readonly mediaStore?: MediaStore | undefined;
  readonly assetHandler?: AssetHandler | undefined;
  readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  readonly ogImageCache?: OgImageCache | undefined;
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
  readonly entityStore: Pick<EntityReadStore, 'getEntity'> &
    Partial<Pick<EntityReadStore, 'getEntityBySlug'>>;
  readonly clock: Clock;
  readonly mode?: 'private' | 'public' | undefined;
  readonly sessionSecret: string;
}

/**
 * Mints a signed, single-target `?og=` preview key for a non-living entity or explorer route
 * on private archives so direct share links unfurl cleanly in messaging apps without bypassing auth.
 */
export function createOgPreviewKeyRouteHandler(deps: OgPreviewKeyRouteHandlerDeps): HttpRouteHandler {
  const { siteConfig, entityStore, clock, mode = 'private', sessionSecret } = deps;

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
    const targetPathname = new URL(safePath, 'https://kinloom.local').pathname;
    const resolved = await resolveOgPreviewTargetForPath({
      pathname: targetPathname,
      entityStore,
      siteConfig,
      clock,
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
