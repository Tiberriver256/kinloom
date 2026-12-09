import {
  type AssetHandler,
  type Clock,
  type EntityReadStore,
  KINLOOM_OG_DIMENSIONS,
  type KinloomSiteConfig,
  parseEntityPayload,
  resolveRouteOgMetadata,
} from '@kinloom/core';
import { z } from 'zod';
import { KinloomHttpError } from '../../errors.js';
import { type AuthService, sanitizeNextPath } from '../../services/authService.js';
import { enforceCsrfOrigin } from '../authMiddleware.js';
import {
  buildAuthErrorRedirectUrl,
  decodeSegment,
  type HttpRouteHandler,
  isBrowserNavigation,
  jsonResponse,
  mapAuthErrorToBrowserCode,
  readJsonBody,
  redirectResponse,
} from '../httpPrimitives.js';
import { signOgShareToken } from '../ogShareToken.js';
import type { InviteInvalidReason, MagicLinkInvalidReason, OAuthFailureReason } from '../securityEvents.js';
import {
  getOAuthCookieName,
  getSessionCookieName,
  readOAuthCookieRaw,
  readSessionCookieRaw,
  serializeClearCookie,
  serializeSetCookie,
  signOAuthStateToken,
  signSessionToken,
  verifyOAuthStateToken,
} from '../session.js';

const MagicLinkRequestSchema = z.object({
  email: z.string().trim().email(),
  next: z.string().optional(),
  invite_token: z.string().trim().min(1).max(256).optional(),
});

function readErrorDetailField(error: KinloomHttpError, key: string): string | null {
  if (typeof error.details !== 'object' || error.details === null || !(key in error.details)) {
    return null;
  }
  const value = (error.details as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

function classifyOAuthFailureReason(error: unknown): OAuthFailureReason {
  if (error instanceof KinloomHttpError) {
    switch (error.code) {
      case 'GOOGLE_CANCELLED':
        return 'cancelled';
      case 'GOOGLE_AUTH_FAILED':
        return 'provider_error';
      case 'INVALID_OAUTH_STATE':
        return 'invalid_state';
      case 'AUTH_PROVIDER_UNCONFIGURED':
        return 'provider_unconfigured';
      case 'INVITE_REQUIRED':
        return error.message.toLowerCase().includes('verified email')
          ? 'email_unverified'
          : 'invite_required';
      default:
        return 'exchange_failed';
    }
  }
  return 'exchange_failed';
}

function classifyMagicLinkInvalidReason(error: unknown): MagicLinkInvalidReason {
  if (error instanceof KinloomHttpError) {
    if (error.code === 'TOKEN_INVALID_OR_EXPIRED') {
      const tokenStatus = readErrorDetailField(error, 'token_status');
      if (tokenStatus === 'used' || tokenStatus === 'invalid' || tokenStatus === 'expired') {
        return tokenStatus;
      }
      return 'expired';
    }
    if (error.code === 'INVITE_REQUIRED') {
      return 'invite_required';
    }
  }
  return 'invalid';
}

function classifyInviteInvalidReason(error: unknown): InviteInvalidReason {
  if (error instanceof KinloomHttpError) {
    const status = readErrorDetailField(error, 'invite_status');
    if (status === 'missing' || status === 'not_found' || status === 'expired' || status === 'revoked') {
      return status;
    }
  }
  return 'not_found';
}

function resolveHttpErrorStatus(error: unknown, fallbackStatus: number): number {
  return error instanceof KinloomHttpError ? error.status : fallbackStatus;
}

const LINK_PREVIEW_BOT_UA_RE =
  /facebookexternalhit|applebot|whatsapp|slackbot|discordbot|twitterbot|linkedinbot|telegrambot/i;

function isLinkPreviewBot(userAgent: string | null): boolean {
  return Boolean(userAgent && LINK_PREVIEW_BOT_UA_RE.test(userAgent));
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildGenericInvitePreviewHtml(siteTitle: string): string {
  const safeTitle = escapeHtmlAttr(siteTitle || 'Family Archive');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>You&#39;re invited to ${safeTitle}</title><meta property="og:title" content="You&#39;re invited to ${safeTitle}" /><meta property="og:description" content="Open our private family archive as a guest in one tap — no account or password needed." /><meta property="og:type" content="website" /><meta name="robots" content="noindex, nofollow" /></head><body><p>You&#39;re invited to ${safeTitle}.</p></body></html>`;
}

function extractPersonSlugFromNextPath(nextPath: string): string | null {
  try {
    const parsed = new URL(nextPath, 'https://placeholder.invalid');
    const match = parsed.pathname.match(/^\/person\/([^/]+)$/);
    if (!match?.[1]) {
      return null;
    }
    const slug = decodeSegment(match[1]).trim();
    return slug || null;
  } catch {
    return null;
  }
}

function buildPersonInvitePreviewHtml(params: {
  readonly title: string;
  readonly description: string;
  readonly imageUrl?: string | undefined;
  readonly imageAlt: string;
  readonly siteTitle: string;
}): string {
  const safeTitle = escapeHtmlAttr(params.title);
  const safeDescription = escapeHtmlAttr(params.description);
  const safeImageAlt = escapeHtmlAttr(params.imageAlt);
  const safeSiteTitle = escapeHtmlAttr(params.siteTitle);
  const imageTags = params.imageUrl
    ? `<meta property="og:image" content="${escapeHtmlAttr(params.imageUrl)}" />` +
      `<meta property="og:image:type" content="image/png" />` +
      `<meta property="og:image:width" content="${KINLOOM_OG_DIMENSIONS.width}" />` +
      `<meta property="og:image:height" content="${KINLOOM_OG_DIMENSIONS.height}" />` +
      `<meta property="og:image:alt" content="${safeImageAlt}" />` +
      `<meta name="twitter:card" content="summary_large_image" />` +
      `<meta name="twitter:image" content="${escapeHtmlAttr(params.imageUrl)}" />` +
      `<meta name="twitter:image:alt" content="${safeImageAlt}" />`
    : `<meta name="twitter:card" content="summary" />`;
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8" />` +
    `<title>${safeTitle}</title>` +
    `<meta property="og:site_name" content="${safeSiteTitle}" />` +
    `<meta property="og:title" content="${safeTitle}" />` +
    `<meta property="og:description" content="${safeDescription}" />` +
    `<meta property="og:type" content="profile" />` +
    imageTags +
    `<meta name="twitter:title" content="${safeTitle}" />` +
    `<meta name="twitter:description" content="${safeDescription}" />` +
    `<meta name="robots" content="noindex, nofollow" />` +
    `</head><body><p>${safeDescription}</p></body></html>`
  );
}

function buildGenericMagicLinkPreviewHtml(siteTitle: string): string {
  const safeTitle = escapeHtmlAttr(siteTitle.trim() || 'Family Archive');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Sign in to ${safeTitle} — Kinloom</title><meta name="robots" content="noindex, nofollow" /></head><body><p>Confirm your sign-in link to open ${safeTitle}.</p></body></html>`;
}

function buildMagicLinkConfirmationHtml(params: {
  readonly siteTitle: string;
  readonly rawToken: string;
  readonly nextPath: string;
  readonly magicLinkTtlMinutes?: number | undefined;
}): string {
  const safeTitle = escapeHtmlAttr(params.siteTitle.trim() || 'Family Archive');
  const safeToken = escapeHtmlAttr(params.rawToken);
  const safeNext = escapeHtmlAttr(params.nextPath);
  const ttlMinutes = params.magicLinkTtlMinutes ?? 15;
  const ttlLabel = ttlMinutes === 1 ? '1 minute' : `${ttlMinutes} minutes`;

  const styles = [
    ':root{color-scheme:light dark;}',
    '*{box-sizing:border-box;}',
    'html,body{margin:0;padding:0;min-height:100%;}',
    "body{background-color:#fdf9f0;color:#1c1c16;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;min-height:100vh;display:flex;flex-direction:column;justify-content:space-between;-webkit-font-smoothing:antialiased;}",
    '.kl-main{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:40px 24px;}',
    '.kl-card{width:100%;max-width:460px;background-color:#ffffff;border:1px solid rgba(197,198,207,0.6);border-radius:8px;padding:40px;box-shadow:0 2px 8px rgba(61,58,53,0.06);}',
    '.kl-kicker-row{display:flex;align-items:center;gap:8px;margin-bottom:24px;}',
    '.kl-emblem{color:#041534;flex-shrink:0;}',
    '.kl-kicker{font-size:11px;line-height:16px;letter-spacing:0.1em;font-weight:500;text-transform:uppercase;color:#45464e;}',
    "h1{margin:0 0 16px 0;font-family:'Newsreader',Georgia,'Times New Roman',serif;font-size:32px;line-height:40px;letter-spacing:-0.01em;font-weight:500;color:#041534;}",
    '.kl-body{margin:0 0 24px 0;font-size:16px;line-height:26px;color:#45464e;}',
    '.kl-strip{background-color:#f7f3ea;border:1px solid rgba(197,198,207,0.6);border-radius:4px;padding:10px 16px;margin-bottom:24px;font-size:14px;line-height:22px;color:#1c1c16;}',
    '.kl-strip strong{font-weight:600;color:#041534;}',
    '.kl-form{margin:0;}',
    '.kl-submit{width:100%;display:block;border:0;background-color:#1b2a4a;color:#ffffff;font-family:inherit;font-size:14px;line-height:20px;letter-spacing:0.01em;font-weight:600;padding:12px 24px;border-radius:4px;cursor:pointer;transition:background-color 150ms ease;}',
    '.kl-submit:hover{background-color:#041534;}',
    '.kl-submit:focus-visible{outline:2px solid #041534;outline-offset:2px;}',
    '.kl-fallback{margin-top:24px;text-align:center;}',
    '.kl-fallback a{font-size:14px;line-height:22px;color:#45464e;text-decoration:underline;text-underline-offset:4px;text-decoration-color:#c5c6cf;}',
    '.kl-fallback a:hover{color:#041534;text-decoration-color:#041534;}',
    '.kl-caption{margin:16px 0 0 0;text-align:center;font-size:11px;line-height:16px;letter-spacing:0.04em;color:#5c5d66;}',
    '.kl-below{margin:24px 0 0 0;text-align:center;font-size:14px;line-height:22px;color:#45464e;}',
    '.kl-footer{width:100%;padding:24px 32px;text-align:center;font-size:13px;line-height:20px;color:#45464e;}',
    '@media (max-width:520px){.kl-main{padding:24px 16px;}.kl-card{padding:28px 24px;}h1{font-size:28px;line-height:36px;}}',
    '@media (prefers-color-scheme: dark){',
    'body{background-color:#171614;color:#e4ddd0;}',
    '.kl-card{background-color:#1f1d1a;border-color:#3a3630;box-shadow:0 2px 10px rgba(0,0,0,0.35);}',
    '.kl-emblem,h1,.kl-strip strong{color:#f5efe2;}',
    '.kl-kicker,.kl-body,.kl-below,.kl-footer{color:#d7cec0;}',
    '.kl-strip{background-color:#2a2723;border-color:#3a3630;color:#e4ddd0;}',
    '.kl-submit{background-color:#f6d191;color:#171614;}',
    '.kl-submit:hover{background-color:#e7c08b;}',
    '.kl-submit:focus-visible{outline-color:#f6d191;}',
    '.kl-fallback a{color:#d7cec0;text-decoration-color:#686256;}',
    '.kl-fallback a:hover{color:#f6d191;text-decoration-color:#f6d191;}',
    '.kl-caption{color:#b5ab9c;}',
    '}',
  ].join('');

  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '<meta name="robots" content="noindex, nofollow" />',
    `<title>Sign in to ${safeTitle} — Kinloom</title>`,
    `<style>${styles}</style>`,
    '</head>',
    '<body>',
    '<main class="kl-main">',
    '<section class="kl-card" aria-labelledby="signin-heading">',
    '<div class="kl-kicker-row">',
    '<svg class="kl-emblem" aria-hidden="true" fill="none" height="20" viewBox="0 0 24 24" width="20" xmlns="http://www.w3.org/2000/svg">',
    '<rect height="18" rx="1.5" stroke="currentColor" stroke-width="1.5" width="18" x="3" y="3"></rect>',
    '<line stroke="currentColor" stroke-width="1.25" x1="8" x2="8" y1="3" y2="21"></line>',
    '<line stroke="currentColor" stroke-width="1.25" x1="12" x2="12" y1="3" y2="21"></line>',
    '<line stroke="currentColor" stroke-width="1.25" x1="16" x2="16" y1="3" y2="21"></line>',
    '<line stroke="currentColor" stroke-width="1.25" x1="3" x2="21" y1="9" y2="9"></line>',
    '<line stroke="currentColor" stroke-width="1.25" x1="3" x2="21" y1="15" y2="15"></line>',
    '</svg>',
    '<span class="kl-kicker">Private Family Archive</span>',
    '</div>',
    `<h1 id="signin-heading">Sign in to ${safeTitle}</h1>`,
    '<p class="kl-body">Confirm your one-time sign-in link to open your family archive. This extra step protects your link from automated email scanners.</p>',
    `<div class="kl-strip"><strong>One-time sign-in link</strong> &middot; Valid for ${ttlLabel}</div>`,
    '<form class="kl-form" method="POST" action="/api/auth/magic-link/verify">',
    `<input type="hidden" name="token" value="${safeToken}" />`,
    `<input type="hidden" name="next" value="${safeNext}" />`,
    `<button class="kl-submit" type="submit">Continue to ${safeTitle}</button>`,
    '</form>',
    `<div class="kl-fallback"><a href="${safeNext}">Link expired? Request a new sign-in link</a></div>`,
    '<p class="kl-caption">If you did not request this sign-in email, you can safely close this tab.</p>',
    '</section>',
    '<p class="kl-below">Kinloom &middot; Private Family Archive</p>',
    '</main>',
    '<footer class="kl-footer">Kinloom &middot; Private Family History Archive</footer>',
    '</body>',
    '</html>',
  ].join('');
}

async function readMagicLinkVerifyPayload(request: Request): Promise<{
  readonly token: string;
  readonly next: string | null;
}> {
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(await request.text());
    return {
      token: params.get('token') ?? '',
      next: params.get('next'),
    };
  }
  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData();
    const rawToken = form.get('token');
    const rawNext = form.get('next');
    return {
      token: typeof rawToken === 'string' ? rawToken : '',
      next: typeof rawNext === 'string' ? rawNext : null,
    };
  }
  const body = await readJsonBody(request);
  if (typeof body !== 'object' || body === null) {
    return { token: '', next: null };
  }
  const record = body as Record<string, unknown>;
  return {
    token: typeof record['token'] === 'string' ? record['token'] : '',
    next: typeof record['next'] === 'string' ? record['next'] : null,
  };
}

export interface AuthRouteHandlerDeps {
  readonly authService: AuthService;
  readonly clock: Clock;
  readonly sessionSecret: string;
  readonly sessionTtlSeconds: number;
  readonly oauthCookieTtlSeconds: number;
  readonly magicLinkTtlMinutes?: number | undefined;
  readonly siteTitle?: string | undefined;
  readonly siteConfig?: KinloomSiteConfig | undefined;
  readonly repository?: Pick<EntityReadStore, 'getEntity' | 'getEntityBySlug'> | undefined;
  readonly hasOgImageRasterizer?: boolean | undefined;
  readonly assetHandler?: AssetHandler | undefined;
  readonly resolveMcpCapability?: (origin: string) => Promise<{
    hasMcp: boolean;
    mcpEndpointUrl?: string;
    mcpAuthMode?: 'bearer' | 'oauth' | 'public_anonymous';
  }>;
}

export function createAuthRouteHandler(deps: AuthRouteHandlerDeps): HttpRouteHandler {
  const {
    authService,
    clock,
    sessionSecret,
    sessionTtlSeconds,
    oauthCookieTtlSeconds,
    magicLinkTtlMinutes,
    siteTitle,
    siteConfig,
    repository,
    hasOgImageRasterizer = false,
    assetHandler,
    resolveMcpCapability,
  } = deps;

  return async (ctx) => {
    const { request, url, pathname, method, isSecure, segments, auth, telemetry } = ctx;

    if (method === 'GET' && pathname === '/api/auth/me') {
      const info = authService.getSessionInfo(auth.principal);
      if (resolveMcpCapability && info.capabilities.hasMcp === undefined) {
        const mcpCap = await resolveMcpCapability(url.origin);
        info.capabilities.hasMcp = mcpCap.hasMcp;
        if (mcpCap.hasMcp && mcpCap.mcpEndpointUrl) {
          info.capabilities.mcpEndpointUrl = mcpCap.mcpEndpointUrl;
        }
        if (mcpCap.hasMcp && mcpCap.mcpAuthMode) {
          info.capabilities.mcpAuthMode = mcpCap.mcpAuthMode;
        }
      }
      return jsonResponse(info, 200);
    }

    if (method === 'GET' && pathname === '/api/auth/me/onboarding') {
      const onboarding = await authService.getOnboardingSession(auth.principal);
      return jsonResponse(onboarding, 200, { 'cache-control': 'no-store' });
    }

    if (method === 'PUT' && pathname === '/api/auth/me/onboarding') {
      enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
      const body = await readJsonBody(request);
      const updated = await authService.updateOnboardingSession(auth.principal, body);
      return jsonResponse(updated, 200, { 'cache-control': 'no-store' });
    }

    if (method === 'GET' && pathname === '/api/auth/google/start') {
      const requestedNext = url.searchParams.get('next');
      const selectAccountParam = url.searchParams.get('select_account')?.trim().toLowerCase();
      const promptParam = url.searchParams.get('prompt')?.trim().toLowerCase();
      const selectAccount =
        selectAccountParam === '1' || selectAccountParam === 'true' || promptParam === 'select_account';
      try {
        const redirectUri = `${url.origin}/api/auth/google/callback`;
        const inviteToken = url.searchParams.get('invite_token')?.trim() || auth.inviteToken;
        const started = await authService.startGoogleAuth({
          redirectUri,
          inviteToken,
          nextPath: requestedNext,
          selectAccount,
        });
        const oauthToken = await signOAuthStateToken({
          secret: sessionSecret,
          clock,
          ttlSeconds: oauthCookieTtlSeconds,
          state: started.state,
          code_verifier: started.codeVerifier,
          invite_token: started.inviteToken,
          next_path: started.nextPath,
        });
        const oauthCookie = serializeSetCookie({
          name: getOAuthCookieName(isSecure),
          value: oauthToken,
          maxAgeSeconds: oauthCookieTtlSeconds,
          isSecure,
        });
        return redirectResponse(started.authorizationUrl, [oauthCookie]);
      } catch (error) {
        const browserNav = isBrowserNavigation(request);
        telemetry?.queueSecurityEvent({
          type: 'auth.oauth.failed',
          status: browserNav ? 302 : resolveHttpErrorStatus(error, 500),
          reason: classifyOAuthFailureReason(error),
          provider: 'google',
        });
        if (browserNav) {
          const errorCode = mapAuthErrorToBrowserCode(error, 'google');
          return redirectResponse(buildAuthErrorRedirectUrl(requestedNext, errorCode, 'google'));
        }
        throw error;
      }
    }

    if (method === 'GET' && pathname === '/api/auth/google/callback') {
      const oauthError = url.searchParams.get('error')?.trim() ?? '';
      const code = url.searchParams.get('code')?.trim() ?? '';
      const state = url.searchParams.get('state')?.trim() ?? '';
      const rawOAuthCookie = readOAuthCookieRaw(request, isSecure);
      const oauthState = rawOAuthCookie
        ? await verifyOAuthStateToken(sessionSecret, rawOAuthCookie, clock)
        : null;
      const fallbackNextPath = sanitizeNextPath(oauthState?.next_path);

      try {
        if (oauthError) {
          if (oauthError === 'access_denied') {
            throw new KinloomHttpError(400, 'GOOGLE_CANCELLED', 'Google sign-in was canceled.');
          }
          throw new KinloomHttpError(400, 'GOOGLE_AUTH_FAILED', 'Google sign-in could not be completed.');
        }

        if (!code || !state || !rawOAuthCookie) {
          throw new KinloomHttpError(400, 'INVALID_OAUTH_STATE', 'Missing or expired OAuth state.');
        }

        if (!oauthState || oauthState.state !== state) {
          throw new KinloomHttpError(400, 'INVALID_OAUTH_STATE', 'OAuth state verification failed.');
        }

        const { user } = await authService.completeGoogleAuth({
          code,
          codeVerifier: oauthState.code_verifier,
          redirectUri: `${url.origin}/api/auth/google/callback`,
          inviteToken: oauthState.invite_token,
        });

        const sessionToken = await signSessionToken({
          secret: sessionSecret,
          clock,
          ttlSeconds: sessionTtlSeconds,
          payload: {
            kind: 'user',
            email: user.email,
            display_name: user.display_name,
            role: user.role,
          },
        });

        return redirectResponse(sanitizeNextPath(oauthState.next_path), [
          serializeClearCookie(getOAuthCookieName(isSecure), isSecure),
          serializeSetCookie({
            name: getSessionCookieName(isSecure),
            value: sessionToken,
            maxAgeSeconds: sessionTtlSeconds,
            isSecure,
          }),
        ]);
      } catch (error) {
        const browserNav = isBrowserNavigation(request);
        telemetry?.queueSecurityEvent({
          type: 'auth.oauth.failed',
          status: browserNav ? 302 : resolveHttpErrorStatus(error, 400),
          reason: classifyOAuthFailureReason(error),
          provider: 'google',
        });
        if (browserNav) {
          const errorCode = mapAuthErrorToBrowserCode(error, 'google');
          const clearCookies = [serializeClearCookie(getOAuthCookieName(isSecure), isSecure)];
          if (auth.principal.kind === 'anonymous' && readSessionCookieRaw(request, isSecure)) {
            clearCookies.push(serializeClearCookie(getSessionCookieName(isSecure), isSecure));
          }
          return redirectResponse(
            buildAuthErrorRedirectUrl(fallbackNextPath, errorCode, 'google'),
            clearCookies
          );
        }
        throw error;
      }
    }

    if (method === 'POST' && pathname === '/api/auth/magic-link/request') {
      enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
      const body = MagicLinkRequestSchema.parse(await readJsonBody(request));
      try {
        const result = await authService.requestMagicLink({
          email: body.email,
          inviteToken: body.invite_token ?? auth.inviteToken,
          verifyBaseUrl: `${url.origin}/api/auth/magic-link/verify`,
          nextPath: body.next,
        });
        return jsonResponse(result, 202);
      } catch (error) {
        if (error instanceof KinloomHttpError && error.code === 'RATE_LIMITED') {
          telemetry?.queueSecurityEvent({
            type: 'auth.magic_link.rate_limited',
            status: 429,
            reason: 'rate_limit_exceeded',
          });
        }
        throw error;
      }
    }

    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/auth/magic-link/verify') {
      const headers = new Headers({
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'private, no-store',
        'referrer-policy': 'no-referrer',
        'x-robots-tag': 'noindex, nofollow',
      });
      if (method === 'HEAD' || isLinkPreviewBot(request.headers.get('user-agent'))) {
        return new Response(
          method === 'HEAD' ? null : buildGenericMagicLinkPreviewHtml(siteTitle ?? 'Family Archive'),
          { status: 200, headers }
        );
      }

      const rawToken = url.searchParams.get('token') ?? '';
      const nextPath = sanitizeNextPath(url.searchParams.get('next'));
      const html = buildMagicLinkConfirmationHtml({
        siteTitle: siteTitle ?? 'Family Archive',
        rawToken,
        nextPath,
        magicLinkTtlMinutes,
      });
      return new Response(html, { status: 200, headers });
    }

    if (method === 'POST' && pathname === '/api/auth/magic-link/verify') {
      enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
      const payload = await readMagicLinkVerifyPayload(request);
      const rawToken = payload.token;
      const nextPath = sanitizeNextPath(payload.next);
      try {
        const { user, nextPath: persistedNextPath } = await authService.verifyMagicLink({ rawToken });
        const redirectNextPath = persistedNextPath ?? nextPath;
        const sessionToken = await signSessionToken({
          secret: sessionSecret,
          clock,
          ttlSeconds: sessionTtlSeconds,
          payload: {
            kind: 'user',
            email: user.email,
            display_name: user.display_name,
            role: user.role,
          },
        });
        const res = redirectResponse(
          redirectNextPath,
          [
            serializeSetCookie({
              name: getSessionCookieName(isSecure),
              value: sessionToken,
              maxAgeSeconds: sessionTtlSeconds,
              isSecure,
            }),
          ],
          303
        );
        res.headers.set('referrer-policy', 'no-referrer');
        return res;
      } catch (error) {
        const browserNav = isBrowserNavigation(request);
        const status = browserNav ? 303 : resolveHttpErrorStatus(error, 400);
        if (
          error instanceof KinloomHttpError &&
          error.code === 'INVITE_REQUIRED' &&
          readErrorDetailField(error, 'invite_status') !== null
        ) {
          telemetry?.queueSecurityEvent({
            type: 'auth.invite.invalid',
            status,
            reason: classifyInviteInvalidReason(error),
          });
        } else {
          telemetry?.queueSecurityEvent({
            type: 'auth.magic_link.invalid_or_expired',
            status,
            reason: classifyMagicLinkInvalidReason(error),
          });
        }
        if (browserNav) {
          const errorCode = mapAuthErrorToBrowserCode(error, 'magic_link');
          const clearCookies: string[] = [];
          if (auth.principal.kind === 'anonymous' && readSessionCookieRaw(request, isSecure)) {
            clearCookies.push(serializeClearCookie(getSessionCookieName(isSecure), isSecure));
          }
          const res = redirectResponse(
            buildAuthErrorRedirectUrl(nextPath, errorCode, 'magic_link'),
            clearCookies,
            303
          );
          res.headers.set('referrer-policy', 'no-referrer');
          return res;
        }
        throw error;
      }
    }

    if (
      method === 'GET' &&
      segments.length === 5 &&
      segments[0] === 'api' &&
      segments[1] === 'auth' &&
      segments[2] === 'invite' &&
      segments[4] === 'preview'
    ) {
      const inviteToken = decodeSegment(segments[3]);
      const preview = await authService.previewInvite(inviteToken);
      if (preview.status !== 'active' || !preview.invite) {
        telemetry?.queueSecurityEvent({
          type: 'auth.invite.invalid',
          status: 200,
          reason: preview.status === 'active' ? 'not_found' : preview.status,
        });
        return jsonResponse({ status: preview.status, label: null, expires_at: null }, 200, {
          'referrer-policy': 'no-referrer',
        });
      }
      return jsonResponse(
        {
          status: 'active',
          label: preview.invite.label,
          expires_at: preview.invite.expires_at,
        },
        200,
        { 'referrer-policy': 'no-referrer' }
      );
    }

    if (
      (method === 'GET' || method === 'HEAD') &&
      ((segments.length === 4 &&
        segments[0] === 'api' &&
        segments[1] === 'auth' &&
        segments[2] === 'invite') ||
        (segments.length === 2 && segments[0] === 'invite'))
    ) {
      const nextPath = sanitizeNextPath(url.searchParams.get('next'));
      const isLandingPageRoute = segments.length === 2 && segments[0] === 'invite';

      // Link-preview crawlers (iMessage, WhatsApp, Slack, etc.) and HEAD checks must never redeem or inflate uses.
      if (method === 'HEAD' || isLinkPreviewBot(request.headers.get('user-agent'))) {
        const headers = new Headers({
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'private, no-store',
          'referrer-policy': 'no-referrer',
          'x-robots-tag': 'noindex, nofollow',
        });
        if (method === 'HEAD') {
          return new Response(null, { status: 200, headers });
        }

        const fallbackTitle = siteTitle ?? siteConfig?.site.title ?? 'Family Archive';
        const personSlug = extractPersonSlugFromNextPath(nextPath);
        if (siteConfig && repository && personSlug) {
          const inviteToken = decodeSegment(segments[segments.length - 1]);
          const preview = await authService.previewInvite(inviteToken);
          if (preview.status === 'active' && preview.invite) {
            const entity = repository.getEntityBySlug
              ? await repository.getEntityBySlug('person', personSlug)
              : await repository.getEntity('person', personSlug);
            if (entity && !entity.deleted_at && 'data' in entity) {
              const person = parseEntityPayload('person', entity.data);
              const refYear = siteConfig.privacy.referenceYear ?? clock.currentYear();
              const ogMeta = resolveRouteOgMetadata({
                siteConfig,
                person,
                ...(refYear !== undefined ? { referenceYear: refYear } : {}),
              });
              if (!ogMeta.redacted) {
                let imageUrl: string | undefined;
                if (hasOgImageRasterizer) {
                  const signedToken = await signOgShareToken({
                    secret: sessionSecret,
                    inviteToken: preview.invite.token,
                    personId: person.id,
                    revisionId: Number(entity.current_revision_id),
                    clock,
                  });
                  imageUrl = `${url.origin}/og/share/${signedToken}.png`;
                }
                return new Response(
                  buildPersonInvitePreviewHtml({
                    title: ogMeta.title,
                    description: ogMeta.description,
                    imageUrl,
                    imageAlt: ogMeta.imageAlt,
                    siteTitle: siteConfig.site.title,
                  }),
                  { status: 200, headers }
                );
              }
            }
          }
        }

        return new Response(buildGenericInvitePreviewHtml(fallbackTitle), { status: 200, headers });
      }

      // Already-authenticated members and active invite guests bypass the invite gate straight to the destination route.
      // Trade-off: for an active `invite_viewer`, bypassing before inspecting the new token intentionally avoids extra
      // DB lookups or burning invite uses and keeps the existing guest cookie unchanged (even if the new link is a fresh
      // 30-day invite or a revoked invite). Once the current pass expires or is revoked, `auth.principal.kind` becomes
      // `'anonymous'` and opening a fresh invite link lands on the gate to redeem the new token normally.
      if (auth.principal.kind === 'user' || auth.principal.kind === 'invite_viewer') {
        const res = redirectResponse(nextPath);
        res.headers.set('referrer-policy', 'no-referrer');
        return res;
      }

      // Issue #133: /invite/:token lands unauthenticated visitors on the Sign-In gate without auto-starting a guest session.
      if (isLandingPageRoute) {
        if (isBrowserNavigation(request)) {
          const baseRes = assetHandler
            ? await assetHandler.fetch(request)
            : new Response(
                `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>${escapeHtmlAttr(siteTitle ?? 'Family Archive')}</title></head><body><div id="root"></div></body></html>`,
                { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
              );
          const headers = new Headers(baseRes.headers);
          headers.set('cache-control', 'private, no-store');
          headers.set('referrer-policy', 'no-referrer');
          headers.set('x-robots-tag', 'noindex, nofollow');
          if (auth.principal.kind === 'anonymous' && readSessionCookieRaw(request, isSecure)) {
            headers.append('set-cookie', serializeClearCookie(getSessionCookieName(isSecure), isSecure));
          }
          return new Response(baseRes.body, { status: baseRes.status, headers });
        }

        const inviteToken = decodeSegment(segments[1]);
        const preview = await authService.previewInvite(inviteToken);
        if (preview.status !== 'active' || !preview.invite) {
          telemetry?.queueSecurityEvent({
            type: 'auth.invite.invalid',
            status: 404,
            reason: preview.status === 'active' ? 'not_found' : preview.status,
          });
          throw new KinloomHttpError(
            404,
            'INVITE_INVALID_OR_REVOKED',
            'This invite link is invalid, expired, or has been revoked.',
            { invite_status: preview.status }
          );
        }
        return jsonResponse(
          {
            status: 'active',
            label: preview.invite.label,
            expires_at: preview.invite.expires_at,
            next: nextPath,
          },
          200,
          { 'referrer-policy': 'no-referrer' }
        );
      }

      try {
        const inviteToken = decodeSegment(segments[segments.length - 1]);
        const { invite } = await authService.redeemInvite(inviteToken);
        const sessionToken = await signSessionToken({
          secret: sessionSecret,
          clock,
          ttlSeconds: sessionTtlSeconds,
          payload: {
            kind: 'invite_viewer',
            invite_token: invite.token,
            label: invite.label,
          },
        });
        const res = redirectResponse(nextPath, [
          serializeSetCookie({
            name: getSessionCookieName(isSecure),
            value: sessionToken,
            maxAgeSeconds: sessionTtlSeconds,
            isSecure,
          }),
        ]);
        res.headers.set('referrer-policy', 'no-referrer');
        return res;
      } catch (error) {
        const browserNav = isBrowserNavigation(request);
        telemetry?.queueSecurityEvent({
          type: 'auth.invite.invalid',
          status: browserNav ? 302 : resolveHttpErrorStatus(error, 404),
          reason: classifyInviteInvalidReason(error),
        });
        if (browserNav) {
          const errorCode = mapAuthErrorToBrowserCode(error, 'invite');
          const clearCookies: string[] = [];
          if (auth.principal.kind === 'anonymous' && readSessionCookieRaw(request, isSecure)) {
            clearCookies.push(serializeClearCookie(getSessionCookieName(isSecure), isSecure));
          }
          const res = redirectResponse(
            buildAuthErrorRedirectUrl(nextPath, errorCode, 'invite'),
            clearCookies
          );
          res.headers.set('referrer-policy', 'no-referrer');
          return res;
        }
        throw error;
      }
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
      const headers = new Headers({ 'cache-control': 'no-store' });
      headers.append('set-cookie', serializeClearCookie(getSessionCookieName(isSecure), isSecure));
      return new Response(null, { status: 204, headers });
    }

    return null;
  };
}
