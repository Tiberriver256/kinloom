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
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildGenericInvitePreviewHtml(siteTitle: string): string {
  const safeTitle = escapeHtmlAttr(siteTitle || 'Family Archive');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>You&#39;re invited to ${safeTitle}</title><meta property="og:title" content="You&#39;re invited to ${safeTitle}" /><meta property="og:description" content="Tap to open our private family archive — no password needed." /><meta property="og:type" content="website" /><meta name="robots" content="noindex, nofollow" /></head><body><p>You&#39;re invited to ${safeTitle}.</p></body></html>`;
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

export interface AuthRouteHandlerDeps {
  readonly authService: AuthService;
  readonly clock: Clock;
  readonly sessionSecret: string;
  readonly sessionTtlSeconds: number;
  readonly oauthCookieTtlSeconds: number;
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

    if (method === 'GET' && pathname === '/api/auth/magic-link/verify') {
      const rawToken = url.searchParams.get('token') ?? '';
      const nextPath = sanitizeNextPath(url.searchParams.get('next'));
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
        return redirectResponse(redirectNextPath, [
          serializeSetCookie({
            name: getSessionCookieName(isSecure),
            value: sessionToken,
            maxAgeSeconds: sessionTtlSeconds,
            isSecure,
          }),
        ]);
      } catch (error) {
        const browserNav = isBrowserNavigation(request);
        const status = browserNav ? 302 : resolveHttpErrorStatus(error, 400);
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
          return redirectResponse(buildAuthErrorRedirectUrl(nextPath, errorCode, 'magic_link'), clearCookies);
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

      // Already-signed-in members bypass the invite gate straight to the destination route.
      if (auth.principal.kind === 'user') {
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
