import type { KinloomServerPlugin, KinloomServerPluginContext, PluginDatabasePort } from '@kinloom/core';
import {
  acceptsHtml,
  extractDigestToken,
  jsonResp,
  prefersJson,
  renderDigestActionHtml,
  resolveSafeArchiveHref,
  UNSUB_SECURITY_HEADERS,
} from './httpHelpers.js';
import { loadWeeklyDigestSettings, type WeeklyDigestSettingsOptions } from './pluginSettings.js';
import type { WeeklyDigestStore } from './store.js';
import { InvalidTokenRateLimiter, signDigestToken, verifyDigestToken } from './unsubscribeToken.js';

export interface WeeklyDigestSubscriptionRoutesDeps {
  readonly siteOrigin?: string | undefined;
  readonly settingsOptions: WeeklyDigestSettingsOptions;
  readonly resolveStore: (pluginDb?: PluginDatabasePort) => WeeklyDigestStore;
}

export function createWeeklyDigestSubscriptionRoutes(
  deps: WeeklyDigestSubscriptionRoutesDeps
): NonNullable<KinloomServerPlugin['routes']> {
  const invalidTokenLimiter = new InvalidTokenRateLimiter();

  return [
    {
      method: 'GET',
      pathPrefix: '/api/plugins/weekly-digest/subscription',
      minRole: 'viewer',
      handle: async (ctx: KinloomServerPluginContext) => {
        if (ctx.principal.kind !== 'user') {
          return jsonResp({ error: { code: 'FORBIDDEN', message: 'Registered user account required' } }, 403);
        }
        const store = deps.resolveStore(ctx.pluginDb);
        const [settings, sub] = await Promise.all([
          loadWeeklyDigestSettings(deps.settingsOptions, ctx.ports),
          store.getSubscriber(ctx.principal.email),
        ]);
        return jsonResp({
          enabled: settings.enabled,
          email: ctx.principal.email.toLowerCase(),
          subscribed: Boolean(sub?.subscribed && !sub.suppressed_at),
          suppressed: Boolean(sub?.suppressed_at),
          suppression_reason: sub?.suppression_reason ?? null,
        });
      },
    },
    {
      method: 'POST',
      pathPrefix: '/api/plugins/weekly-digest/subscription',
      minRole: 'viewer',
      handle: async (ctx: KinloomServerPluginContext) => {
        if (ctx.principal.kind !== 'user') {
          return jsonResp({ error: { code: 'FORBIDDEN', message: 'Registered user account required' } }, 403);
        }
        let body: { subscribed?: boolean; consent_source?: 'self_opt_in' | 'onboarding' } = {};
        try {
          body = (await ctx.request.json()) as typeof body;
        } catch {
          return jsonResp({ error: { code: 'VALIDATION_ERROR', message: 'Invalid JSON body' } }, 400);
        }
        const store = deps.resolveStore(ctx.pluginDb);
        const row = await store.upsertSubscriber({
          email: ctx.principal.email,
          subscribed: Boolean(body.subscribed),
          consent_source: body.consent_source === 'onboarding' ? 'onboarding' : 'self_opt_in',
          display_name: ctx.principal.display_name,
          bumpNonce: !body.subscribed,
          nowIso: ctx.ports.clock.nowIso(),
        });
        return jsonResp({
          email: row.email,
          subscribed: row.subscribed,
          suppressed: Boolean(row.suppressed_at),
        });
      },
    },
    {
      method: 'GET',
      pathPrefix: '/api/plugins/weekly-digest/unsubscribe',
      minRole: 'public',
      csrfExempt: true,
      handle: async (ctx: KinloomServerPluginContext) => {
        const settings = await loadWeeklyDigestSettings(
          deps.settingsOptions,
          ctx.ports,
          ctx.derivePluginSigningKey
        );
        const url = new URL(ctx.request.url);
        const archiveTitle = ctx.siteConfig.site.title || 'Family Archive';
        const archiveHref = resolveSafeArchiveHref(deps.siteOrigin, url);

        if (!settings.enabled) {
          if (prefersJson(ctx.request)) {
            return jsonResp({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, 404, {
              ...UNSUB_SECURITY_HEADERS,
            });
          }
          return renderDigestActionHtml({
            title: 'Weekly updates unavailable',
            heading: 'Weekly updates unavailable',
            message: 'Weekly Family Updates emails are not currently enabled for this archive.',
            archiveTitle,
            archiveHref,
            status: 404,
          });
        }
        if (!settings.hmacPrimary) {
          if (prefersJson(ctx.request)) {
            return jsonResp(
              {
                error: {
                  code: 'SERVICE_UNAVAILABLE',
                  message: 'Unsubscribe signing key is not configured',
                },
              },
              503,
              { ...UNSUB_SECURITY_HEADERS }
            );
          }
          return renderDigestActionHtml({
            title: 'Service unavailable',
            heading: 'Service unavailable',
            message:
              'Weekly email preferences are temporarily unavailable. Please try again later or sign in to the archive.',
            archiveTitle,
            archiveHref,
            status: 503,
          });
        }
        const token = url.searchParams.get('token') ?? '';
        const siteOrigin = deps.siteOrigin ?? url.origin;
        const verified = await verifyDigestToken({
          token,
          expectedPurpose: 'unsub',
          expectedOrigin: siteOrigin,
          primarySecret: settings.hmacPrimary,
          previousSecret: settings.hmacPrev,
          nowUnixSeconds: Math.floor(ctx.ports.clock.now().getTime() / 1000),
        });
        if (!verified.ok) {
          if (prefersJson(ctx.request)) {
            return jsonResp(
              { error: { code: 'INVALID_TOKEN', message: 'Invalid or expired unsubscribe link' } },
              400,
              { ...UNSUB_SECURITY_HEADERS }
            );
          }
          return renderDigestActionHtml({
            title: 'Invalid or expired unsubscribe link',
            heading: 'Invalid or expired unsubscribe link',
            message:
              'This unsubscribe link is invalid or has expired. Sign in to your archive account to manage your email preferences.',
            archiveTitle,
            archiveHref,
            status: 400,
          });
        }
        return renderDigestActionHtml({
          title: 'Unsubscribe from Weekly Updates',
          heading: 'Unsubscribe from Weekly Updates',
          message:
            'Confirm below to stop receiving Weekly Family Updates summary emails from this archive. You can turn them back on anytime.',
          archiveTitle,
          archiveHref,
          status: 200,
          form: {
            action: `/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(token)}`,
            submitLabel: 'Confirm Unsubscribe',
            buttonVariant: 'primary',
          },
        });
      },
    },
    {
      method: 'POST',
      pathPrefix: '/api/plugins/weekly-digest/unsubscribe',
      minRole: 'public',
      csrfExempt: true,
      handle: async (ctx: KinloomServerPluginContext) => {
        const settings = await loadWeeklyDigestSettings(
          deps.settingsOptions,
          ctx.ports,
          ctx.derivePluginSigningKey
        );
        const url = new URL(ctx.request.url);
        const wantHtml = acceptsHtml(ctx.request);
        const archiveTitle = ctx.siteConfig.site.title || 'Family Archive';
        const archiveHref = resolveSafeArchiveHref(deps.siteOrigin, url);

        if (!settings.enabled) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Weekly updates unavailable',
              heading: 'Weekly updates unavailable',
              message: 'Weekly Family Updates emails are not currently enabled for this archive.',
              archiveTitle,
              archiveHref,
              status: 404,
            });
          }
          return jsonResp({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, 404, {
            ...UNSUB_SECURITY_HEADERS,
          });
        }
        if (!settings.hmacPrimary) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Service unavailable',
              heading: 'Service unavailable',
              message:
                'Weekly email preferences are temporarily unavailable. Please try again later or sign in to the archive.',
              archiveTitle,
              archiveHref,
              status: 503,
            });
          }
          return jsonResp(
            {
              error: {
                code: 'SERVICE_UNAVAILABLE',
                message: 'Unsubscribe signing key is not configured',
              },
            },
            503,
            { ...UNSUB_SECURITY_HEADERS }
          );
        }
        const ip = ctx.request.headers.get('cf-connecting-ip') ?? 'unknown';
        const nowMs = ctx.ports.clock.now().getTime();
        if (invalidTokenLimiter.isBlocked(ip, nowMs)) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Too many attempts',
              heading: 'Too many attempts',
              message: 'Please wait a few minutes before trying this unsubscribe link again.',
              archiveTitle,
              archiveHref,
              status: 429,
            });
          }
          return jsonResp({ error: { code: 'RATE_LIMITED', message: 'Too many invalid attempts' } }, 429, {
            ...UNSUB_SECURITY_HEADERS,
          });
        }
        const extracted = await extractDigestToken(ctx.request, url);
        if (!extracted.ok) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Request too large',
              heading: 'Request too large',
              message: 'This unsubscribe request exceeded the maximum allowed size.',
              archiveTitle,
              archiveHref,
              status: 413,
            });
          }
          return jsonResp({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' } }, 413, {
            ...UNSUB_SECURITY_HEADERS,
          });
        }
        const token = extracted.token;
        const siteOrigin = deps.siteOrigin ?? url.origin;
        const verified = await verifyDigestToken({
          token,
          expectedPurpose: 'unsub',
          expectedOrigin: siteOrigin,
          primarySecret: settings.hmacPrimary,
          previousSecret: settings.hmacPrev,
          nowUnixSeconds: Math.floor(nowMs / 1000),
        });
        if (!verified.ok) {
          invalidTokenLimiter.recordFailure(ip, nowMs);
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Invalid or expired unsubscribe link',
              heading: 'Invalid or expired unsubscribe link',
              message:
                'This unsubscribe link is invalid or has expired. Sign in to your archive account to manage your email preferences.',
              archiveTitle,
              archiveHref,
              status: 400,
            });
          }
          return jsonResp(
            { error: { code: 'INVALID_TOKEN', message: 'Invalid or expired unsubscribe token' } },
            400,
            { ...UNSUB_SECURITY_HEADERS }
          );
        }

        const store = deps.resolveStore(ctx.pluginDb);
        const existing = await store.getSubscriber(verified.claims.email);
        if (!existing) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Unsubscribed from Weekly Updates',
              heading: 'You are unsubscribed',
              message: 'You will no longer receive Weekly Family Updates summary emails from this archive.',
              archiveTitle,
              archiveHref,
              status: 200,
            });
          }
          return jsonResp({ unsubscribed: true }, 200, {
            ...UNSUB_SECURITY_HEADERS,
          });
        }

        const updated = await store.upsertSubscriber({
          email: verified.claims.email,
          subscribed: false,
          consent_source: 'self_opt_in',
          bumpNonce: true,
          nowIso: ctx.ports.clock.nowIso(),
        });

        const resubToken = await signDigestToken(
          {
            purpose: 'resub',
            canonicalOrigin: siteOrigin,
            email: updated.email,
            subscriptionNonce: updated.subscription_nonce,
            issuedAtUnix: Math.floor(nowMs / 1000),
          },
          settings.hmacPrimary
        );

        if (wantHtml) {
          return renderDigestActionHtml({
            title: 'Unsubscribed from Weekly Updates',
            heading: 'You are unsubscribed',
            message:
              'You will no longer receive Weekly Family Updates summary emails. Changed your mind? You can resubscribe below or anytime from your Account menu.',
            archiveTitle,
            archiveHref,
            status: 200,
            form: {
              action: '/api/plugins/weekly-digest/resubscribe',
              submitLabel: 'Resubscribe to Weekly Updates',
              hiddenToken: resubToken,
              buttonVariant: 'secondary',
            },
          });
        }

        return jsonResp({ unsubscribed: true, resubscribe_token: resubToken }, 200, {
          ...UNSUB_SECURITY_HEADERS,
        });
      },
    },
    {
      method: 'POST',
      pathPrefix: '/api/plugins/weekly-digest/resubscribe',
      minRole: 'public',
      csrfExempt: false,
      handle: async (ctx: KinloomServerPluginContext) => {
        const settings = await loadWeeklyDigestSettings(
          deps.settingsOptions,
          ctx.ports,
          ctx.derivePluginSigningKey
        );
        const url = new URL(ctx.request.url);
        const wantHtml = acceptsHtml(ctx.request);
        const archiveTitle = ctx.siteConfig.site.title || 'Family Archive';
        const archiveHref = resolveSafeArchiveHref(deps.siteOrigin, url);

        if (!settings.enabled) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Weekly updates unavailable',
              heading: 'Weekly updates unavailable',
              message: 'Weekly Family Updates emails are not currently enabled for this archive.',
              archiveTitle,
              archiveHref,
              status: 404,
            });
          }
          return jsonResp({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, 404, {
            ...UNSUB_SECURITY_HEADERS,
          });
        }
        if (!settings.hmacPrimary) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Service unavailable',
              heading: 'Service unavailable',
              message:
                'Weekly email preferences are temporarily unavailable. Please try again later or sign in to the archive.',
              archiveTitle,
              archiveHref,
              status: 503,
            });
          }
          return jsonResp(
            {
              error: {
                code: 'SERVICE_UNAVAILABLE',
                message: 'Unsubscribe signing key is not configured',
              },
            },
            503,
            { ...UNSUB_SECURITY_HEADERS }
          );
        }
        const ip = ctx.request.headers.get('cf-connecting-ip') ?? 'unknown';
        const nowMs = ctx.ports.clock.now().getTime();
        if (invalidTokenLimiter.isBlocked(ip, nowMs)) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Too many attempts',
              heading: 'Too many attempts',
              message: 'Please wait a few minutes before trying this resubscribe link again.',
              archiveTitle,
              archiveHref,
              status: 429,
            });
          }
          return jsonResp({ error: { code: 'RATE_LIMITED', message: 'Too many invalid attempts' } }, 429, {
            ...UNSUB_SECURITY_HEADERS,
          });
        }
        const extracted = await extractDigestToken(ctx.request, url);
        if (!extracted.ok) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Request too large',
              heading: 'Request too large',
              message: 'This resubscribe request exceeded the maximum allowed size.',
              archiveTitle,
              archiveHref,
              status: 413,
            });
          }
          return jsonResp({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' } }, 413, {
            ...UNSUB_SECURITY_HEADERS,
          });
        }
        const token = extracted.token;
        const siteOrigin = deps.siteOrigin ?? url.origin;
        const verified = await verifyDigestToken({
          token,
          expectedPurpose: 'resub',
          expectedOrigin: siteOrigin,
          primarySecret: settings.hmacPrimary,
          previousSecret: settings.hmacPrev,
          nowUnixSeconds: Math.floor(nowMs / 1000),
        });
        if (!verified.ok) {
          invalidTokenLimiter.recordFailure(ip, nowMs);
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Invalid or expired resubscribe link',
              heading: 'Invalid or expired resubscribe link',
              message:
                'This resubscribe link is invalid or has expired. Sign in to the archive to turn Weekly Family Updates back on.',
              archiveTitle,
              archiveHref,
              status: 400,
            });
          }
          return jsonResp(
            { error: { code: 'INVALID_TOKEN', message: 'Invalid or expired resubscribe token' } },
            400,
            { ...UNSUB_SECURITY_HEADERS }
          );
        }

        const store = deps.resolveStore(ctx.pluginDb);
        const existing = await store.getSubscriber(verified.claims.email);
        if (existing?.suppressed_at) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Email delivery paused',
              heading: 'Email delivery paused',
              message:
                'Weekly emails are paused for your address because a previous delivery bounced or was reported.',
              archiveTitle,
              archiveHref,
              status: 403,
            });
          }
          return jsonResp(
            {
              error: {
                code: 'SUPPRESSED',
                message: 'Address is suppressed due to bounce or complaint',
              },
            },
            403,
            { ...UNSUB_SECURITY_HEADERS }
          );
        }
        if (existing && existing.subscription_nonce !== verified.claims.subscriptionNonce) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Resubscribe link already used',
              heading: 'This link was already used',
              message:
                'Your weekly email preference has already been updated. Sign in to the archive anytime to review your settings.',
              archiveTitle,
              archiveHref,
              status: 409,
            });
          }
          return jsonResp(
            { error: { code: 'TOKEN_REPLAYED', message: 'Resubscribe token was already used' } },
            409,
            { ...UNSUB_SECURITY_HEADERS }
          );
        }

        const activeUsers = await ctx.ports.repository.listUsers();
        const isActive = activeUsers.some((u) => u.email.trim().toLowerCase() === verified.claims.email);
        if (!isActive) {
          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Active archive membership required',
              heading: 'Active archive membership required',
              message: 'Weekly Family Updates are available to active archive members.',
              archiveTitle,
              archiveHref,
              status: 403,
            });
          }
          return jsonResp(
            { error: { code: 'FORBIDDEN', message: 'Active archive membership required' } },
            403,
            { ...UNSUB_SECURITY_HEADERS }
          );
        }

        await store.upsertSubscriber({
          email: verified.claims.email,
          subscribed: true,
          consent_source: 'self_opt_in',
          bumpNonce: true,
          nowIso: ctx.ports.clock.nowIso(),
        });

        if (wantHtml) {
          return renderDigestActionHtml({
            title: 'Subscribed to Weekly Updates',
            heading: 'You are resubscribed',
            message:
              'Weekly Family Updates summary emails are turned back on for your account. You can change this preference anytime in your Account menu.',
            archiveTitle,
            archiveHref,
            status: 200,
          });
        }

        return jsonResp({ subscribed: true }, 200, { ...UNSUB_SECURITY_HEADERS });
      },
    },
  ];
}
