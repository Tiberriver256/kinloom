import {
  type Clock,
  type EntityReadStore,
  formatDeceasedLifespan,
  formatPersonOgMetadataLine,
  type KinloomSiteConfig,
  type MediaStore,
  type OgImageRasterizer,
  parseEntityPayload,
  renderOgCardSvg,
  resolveBrandSpec,
  resolveRouteOgMetadata,
} from '@kinloom/core';
import { SystemClock } from '../../adapters/systemClock.js';
import { readStreamToBytes } from '../../crypto.js';
import type { AuthService } from '../../services/authService.js';
import type { ServerPrivacyDisclosure } from '../documentContributions.js';
import {
  buildPersonOgCacheKey,
  buildSiteOgCacheKey,
  computeBrandOgConfigHash,
  renderAndCacheOgPng,
} from '../ogPngRenderer.js';
import { verifyOgShareToken } from '../ogShareToken.js';
import { applySecurityHeaders } from '../securityHeaders.js';

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const DEFAULT_ZERO_TRACKER_BULLET =
  'This archive embeds zero tracking pixels or behavioral analytics trackers.';

export interface RenderPrivacyPolicyOptions {
  readonly disclosures?: readonly ServerPrivacyDisclosure[];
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
  const title = escapeHtml(siteConfig.site.title);
  const familyName = escapeHtml(siteConfig.site.familyName);
  const accent =
    siteConfig.theme?.accent && HEX_COLOR_PATTERN.test(siteConfig.theme.accent)
      ? siteConfig.theme.accent
      : '#1B2A41';
  const analyticsBullets = renderAnalyticsPrivacyBullets(options?.disclosures);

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
    <p class="lead">${title} is a non-commercial, private family history archive maintained for members of the ${familyName} family.</p>

    <h2>Information Used for Sign-In</h2>
    <p>Access to this archive is restricted to invited family members and administrators. When you sign in with Google or a one-time magic-link email, this archive stores only your email address and display name.</p>
    <p>We use this information solely to verify your identity, maintain your session cookie, and attribute historical record edits or notes inside the archive.</p>

    <h2>Protection of Living Relatives</h2>
    <p>Living relatives are automatically protected throughout the archive. Public views redact living individuals, and automated privacy rules strip portraits and residence histories for living people.</p>

    <h2>No Advertising or Third-Party Sharing</h2>
    <ul>
      <li>This archive serves zero advertisements.</li>
${analyticsBullets}
      <li>Your email address, display name, and family records are never sold, rented, or shared with third-party data brokers.</li>
    </ul>

    <h2>Account Removal and Questions</h2>
    <p>To request account deletion, session revocation, or corrections to personal information, contact the archive administrator who provided your invitation.</p>

    <footer>
      <a href="/">Return to ${title}</a>
    </footer>
  </main>
</body>
</html>
`;
}

export interface DynamicOgRequestOptions {
  readonly pathname: string;
  readonly headOnly: boolean;
  readonly isSecure: boolean;
  readonly siteConfig: KinloomSiteConfig;
  readonly repository: Pick<EntityReadStore, 'getEntity'>;
  readonly clock?: Clock;
  readonly mode?: 'private' | 'public';
}

function buildSvgResponse(
  svg: string,
  headOnly: boolean,
  isSecure: boolean,
  cacheControl = 'public, max-age=3600'
): Response {
  return applySecurityHeaders(
    new Response(headOnly ? null : svg, {
      status: 200,
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': cacheControl,
        'referrer-policy': 'same-origin',
      },
    }),
    { isSecure }
  );
}

function renderSiteOgCardSvg(spec: ReturnType<typeof resolveBrandSpec>): string {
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
 * Renders privacy-safe dynamic 1200x630 Open Graph SVG cards for:
 *   - GET /og/site.svg
 *   - GET /og/person/:id.svg (fails closed to the generic site OG card with `private, no-store`
 *     when archive `mode` is `'private'` or omitted, and strictly falls back to the site OG card
 *     in `'public'` mode if the person is living, soft-deleted, or not found)
 *
 * Returns null if the pathname does not match an OG route.
 */
export async function handleDynamicOgRequest(options: DynamicOgRequestOptions): Promise<Response | null> {
  const { pathname, headOnly, isSecure, siteConfig, repository, clock, mode = 'private' } = options;
  const spec = resolveBrandSpec(siteConfig);

  if (pathname === '/og/site.svg') {
    return buildSvgResponse(renderSiteOgCardSvg(spec), headOnly, isSecure);
  }

  const personMatch = pathname.match(/^\/og\/person\/([^/]+)\.svg$/);
  const rawPersonId = personMatch?.[1];
  if (!rawPersonId) {
    return null;
  }

  if (mode === 'private') {
    return buildSvgResponse(renderSiteOgCardSvg(spec), headOnly, isSecure, 'private, no-store');
  }

  let personId: string;
  try {
    personId = decodeURIComponent(rawPersonId);
  } catch {
    personId = rawPersonId;
  }

  const entity = await repository.getEntity('person', personId);
  const person =
    entity && !entity.deleted_at && 'data' in entity ? parseEntityPayload('person', entity.data) : null;
  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
  const ogMeta = resolveRouteOgMetadata({
    siteConfig,
    person,
    ...(refYear !== undefined ? { referenceYear: refYear } : {}),
  });

  // Living or missing people strictly render the generic site-level OG card
  if (!person || ogMeta.redacted) {
    return buildSvgResponse(renderSiteOgCardSvg(spec), headOnly, isSecure);
  }

  const lifespan = formatDeceasedLifespan(person);
  const metadataLine = formatPersonOgMetadataLine(person) || spec.footerCredit || 'Built with Kinloom';
  const svg = renderOgCardSvg({
    kicker: spec.title,
    title: person.full_name.trim() || 'Historical Person',
    subtitle: lifespan,
    metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  });
  return buildSvgResponse(svg, headOnly, isSecure);
}

const MAX_PORTRAIT_EMBED_BYTES = 2 * 1024 * 1024;
const SUPPORTED_PORTRAIT_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif']);
const SAFE_MEDIA_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function extractSafeLocalMediaKey(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('://') || trimmed.startsWith('//') || trimmed.startsWith('data:')) {
    return null;
  }
  let stripped = trimmed;
  if (stripped.startsWith('/media/')) {
    stripped = stripped.slice('/media/'.length);
  } else if (stripped.startsWith('media/')) {
    stripped = stripped.slice('media/'.length);
  } else {
    return null;
  }
  const queryIdx = stripped.indexOf('?');
  if (queryIdx !== -1) {
    stripped = stripped.slice(0, queryIdx);
  }
  if (!stripped || stripped.startsWith('/') || stripped.endsWith('/')) {
    return null;
  }
  const segments = stripped.split('/');
  if (segments.length === 0 || segments.length > 8) {
    return null;
  }
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || !SAFE_MEDIA_SEGMENT_RE.test(segment)) {
      return null;
    }
  }
  return stripped;
}

async function loadPortraitVignetteDataUri(
  person: {
    readonly portrait_url?: string | null | undefined;
    readonly thumb_url?: string | null | undefined;
  },
  mediaStore?: MediaStore
): Promise<string | undefined> {
  if (!mediaStore) {
    return undefined;
  }
  const candidates = [person.thumb_url, person.portrait_url];
  for (const candidate of candidates) {
    const key = extractSafeLocalMediaKey(candidate);
    if (!key) {
      continue;
    }
    try {
      const stored = await mediaStore.get(key);
      if (!stored) {
        continue;
      }
      const mime = stored.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!SUPPORTED_PORTRAIT_MIME_TYPES.has(mime) || stored.sizeBytes > MAX_PORTRAIT_EMBED_BYTES) {
        continue;
      }
      const bytes = await readStreamToBytes(stored.body);
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_PORTRAIT_EMBED_BYTES) {
        continue;
      }
      return `data:${mime};base64,${bytesToBase64(bytes)}`;
    } catch {
      // Ignore unreadable portrait media and fall back to pedigree mark.
    }
  }
  return undefined;
}

function buildShareOgPngResponse(
  pngBytes: Uint8Array | null,
  headOnly: boolean,
  isSecure: boolean
): Response {
  const body = headOnly || !pngBytes ? null : new Uint8Array(pngBytes);
  return applySecurityHeaders(
    new Response(body, {
      status: 200,
      headers: {
        'content-type': 'image/png',
        'cache-control': 'private, no-store',
        'referrer-policy': 'no-referrer',
        'x-robots-tag': 'noindex, nofollow',
      },
    }),
    { isSecure }
  );
}

export interface ShareOgPngRequestOptions {
  readonly pathname: string;
  readonly headOnly: boolean;
  readonly isSecure: boolean;
  readonly siteConfig: KinloomSiteConfig;
  readonly repository: Pick<EntityReadStore, 'getEntity'>;
  readonly authService?: Pick<AuthService, 'previewInviteByHash'> | undefined;
  readonly sessionSecret?: string | undefined;
  readonly mediaStore?: MediaStore | undefined;
  readonly clock?: Clock | undefined;
  readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  readonly rasterizeOgPng?: ((svg: string) => Promise<Uint8Array>) | undefined;
}

/**
 * Handles token-gated `GET /og/share/:token.png` requests.
 * Verifies the short-lived HMAC capability token (which embeds only `sha256(inviteToken)`
 * and an expiration timestamp), re-checks invite liveness in D1, confirms the target person
 * is deceased, and renders/caches a 1200x630 PNG card via the injected `OgImageRasterizer` port.
 * Any invalid, expired, revoked, deleted, or living-person request strictly falls back to
 * the generic site PNG card with zero person data.
 */
export async function handleShareOgPngRequest(options: ShareOgPngRequestOptions): Promise<Response | null> {
  const {
    pathname,
    headOnly,
    isSecure,
    siteConfig,
    repository,
    authService,
    sessionSecret,
    mediaStore,
    clock,
    ogImageRasterizer,
    rasterizeOgPng,
  } = options;

  const match = pathname.match(/^\/og\/share\/([^/]+)\.png$/);
  const rawToken = match?.[1];
  if (!rawToken) {
    return null;
  }

  const rasterize =
    rasterizeOgPng ?? (ogImageRasterizer ? (svg: string) => ogImageRasterizer.rasterizeSvgToPng(svg) : null);
  if (!rasterize) {
    return applySecurityHeaders(
      new Response(headOnly ? null : 'OG PNG rasterizer is not configured on this host.', {
        status: 503,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'private, no-store',
          'referrer-policy': 'no-referrer',
          'x-robots-tag': 'noindex, nofollow',
        },
      }),
      { isSecure }
    );
  }

  if (headOnly) {
    return buildShareOgPngResponse(null, true, isSecure);
  }

  const effectiveClock = clock ?? new SystemClock();
  const spec = resolveBrandSpec(siteConfig);
  const brandHash = await computeBrandOgConfigHash(spec);

  const renderGenericSitePng = async (): Promise<Response> => {
    const pngBytes = await renderAndCacheOgPng({
      cacheKey: buildSiteOgCacheKey(brandHash),
      renderSvg: () =>
        renderOgCardSvg({
          title: spec.title,
          subtitle: spec.subtitle,
          metadataLine: spec.metadataLine,
          footerCredit: spec.footerCredit,
          surface: spec.surface,
          accent: spec.accent,
        }),
      mediaStore,
      rasterize,
    });
    return buildShareOgPngResponse(pngBytes, false, isSecure);
  };

  if (!sessionSecret || !authService) {
    return renderGenericSitePng();
  }

  let token: string;
  try {
    token = decodeURIComponent(rawToken);
  } catch {
    token = rawToken;
  }

  const payload = await verifyOgShareToken(sessionSecret, token, effectiveClock);
  if (!payload) {
    return renderGenericSitePng();
  }

  const invitePreview = await authService.previewInviteByHash(payload.invHash);
  if (invitePreview.status !== 'active' || !invitePreview.invite) {
    return renderGenericSitePng();
  }

  const entity = await repository.getEntity('person', payload.pid);
  if (!entity || entity.deleted_at || !('data' in entity)) {
    return renderGenericSitePng();
  }

  const person = parseEntityPayload('person', entity.data);
  const refYear = siteConfig.privacy.referenceYear ?? effectiveClock.currentYear();
  const ogMeta = resolveRouteOgMetadata({
    siteConfig,
    person,
    ...(refYear !== undefined ? { referenceYear: refYear } : {}),
  });
  if (ogMeta.redacted) {
    return renderGenericSitePng();
  }

  const lifespan = formatDeceasedLifespan(person);
  const metadataLine = formatPersonOgMetadataLine(person);
  const vignetteDataUri = await loadPortraitVignetteDataUri(person, mediaStore);
  const baseCardOptions = {
    kicker: spec.title,
    title: person.full_name.trim() || 'Historical Person',
    subtitle: lifespan,
    metadataLine,
    footerCredit: spec.footerCredit,
    surface: spec.surface,
    accent: spec.accent,
  };

  const pngBytes = await renderAndCacheOgPng({
    cacheKey: buildPersonOgCacheKey(person.id, Number(entity.current_revision_id), brandHash),
    renderSvg: () =>
      renderOgCardSvg({
        ...baseCardOptions,
        ...(vignetteDataUri ? { vignetteDataUri } : {}),
      }),
    ...(vignetteDataUri ? { renderFallbackSvgWithoutPortrait: () => renderOgCardSvg(baseCardOptions) } : {}),
    mediaStore,
    rasterize,
  });

  return buildShareOgPngResponse(pngBytes, false, isSecure);
}

export interface PrivacyAndOgRouteHandlerDeps {
  readonly siteConfig: KinloomSiteConfig;
  readonly entityStore: Pick<EntityReadStore, 'getEntity'>;
  readonly clock: Clock;
  readonly mode?: 'private' | 'public' | undefined;
  readonly authService?: Pick<AuthService, 'previewInviteByHash'> | undefined;
  readonly sessionSecret?: string | undefined;
  readonly mediaStore?: MediaStore | undefined;
  readonly ogImageRasterizer?: OgImageRasterizer | undefined;
  readonly rasterizeOgPng?: ((svg: string) => Promise<Uint8Array>) | undefined;
  readonly privacyDisclosures?: readonly ServerPrivacyDisclosure[] | undefined;
}

export function createPrivacyAndOgRouteHandler(
  deps: PrivacyAndOgRouteHandlerDeps
): (params: { pathname: string; method: string; isSecure: boolean }) => Promise<Response | null> {
  const {
    siteConfig,
    entityStore,
    clock,
    mode = 'private',
    authService,
    sessionSecret,
    mediaStore,
    ogImageRasterizer,
    rasterizeOgPng,
    privacyDisclosures,
  } = deps;

  return async ({ pathname, method, isSecure }) => {
    if (method !== 'GET' && method !== 'HEAD') {
      return null;
    }

    if (pathname === '/privacy' || pathname === '/privacy/') {
      const html = renderPrivacyPolicyHtml(
        siteConfig,
        privacyDisclosures && privacyDisclosures.length > 0 ? { disclosures: privacyDisclosures } : undefined
      );
      return new Response(method === 'HEAD' ? null : html, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=3600',
          'referrer-policy': 'same-origin',
        },
      });
    }

    if (pathname.startsWith('/og/share/')) {
      return handleShareOgPngRequest({
        pathname,
        headOnly: method === 'HEAD',
        isSecure,
        siteConfig,
        repository: entityStore,
        authService,
        sessionSecret,
        mediaStore,
        clock,
        ogImageRasterizer,
        rasterizeOgPng,
      });
    }

    if (siteConfig.brand?.dynamicOg && pathname.startsWith('/og/')) {
      return handleDynamicOgRequest({
        pathname,
        headOnly: method === 'HEAD',
        isSecure,
        siteConfig,
        repository: entityStore,
        clock,
        mode,
      });
    }

    return null;
  };
}
