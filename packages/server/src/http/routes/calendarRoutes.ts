import { KinloomHttpError } from '../../errors.js';
import type { CalendarService } from '../../services/calendarService.js';
import { enforceCsrfOrigin, requireMinRole } from '../authMiddleware.js';
import { type HttpRequestContext, type HttpRouteHandler, jsonResponse } from '../httpPrimitives.js';
import { timeSpan } from '../pluginLifecycle.js';

export interface CalendarRouteHandlerDeps {
  readonly calendarService: CalendarService;
}

function requireSignedInUserEmail(ctx: HttpRequestContext): string {
  requireMinRole(ctx.auth.principal, 'editor', {
    telemetry: ctx.telemetry,
    bearerRejected: ctx.auth.bearerRejected,
  });
  if (ctx.auth.principal.kind !== 'user') {
    throw new KinloomHttpError(
      403,
      'FORBIDDEN',
      'Personal calendar tokens require a signed-in user account.'
    );
  }
  return ctx.auth.principal.email;
}

export function createCalendarRouteHandler(deps: CalendarRouteHandlerDeps): HttpRouteHandler {
  const { calendarService } = deps;

  return async (ctx: HttpRequestContext): Promise<Response | null> => {
    const { request, url, pathname, method, auth, telemetry } = ctx;

    if (method === 'GET' && pathname === '/api/calendar/token') {
      const email = requireSignedInUserEmail(ctx);
      const result = await timeSpan(telemetry, 'd1', () =>
        calendarService.getCalendarToken({
          email,
          origin: url.origin,
        })
      );
      return jsonResponse(result, 200, {
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
        'referrer-policy': 'no-referrer',
      });
    }

    if (method === 'POST' && pathname === '/api/calendar/token/rotate') {
      enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
      const email = requireSignedInUserEmail(ctx);
      const result = await timeSpan(telemetry, 'd1', () =>
        calendarService.rotateCalendarToken({
          email,
          origin: url.origin,
        })
      );
      return jsonResponse(result, 200, {
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
        'referrer-policy': 'no-referrer',
      });
    }

    if (method === 'GET' && pathname === '/api/calendar/milestones.ics') {
      const authenticatedUserEmail = auth.principal.kind === 'user' ? auth.principal.email : null;
      const feed = await timeSpan(telemetry, 'bundle', () =>
        calendarService.getMilestonesIcs({
          origin: url.origin,
          token: url.searchParams.get('token'),
          authenticatedUserEmail,
          categoriesParam: url.searchParams.get('categories'),
          ifNoneMatch: request.headers.get('if-none-match'),
        })
      );

      const headers: Record<string, string> = {
        etag: feed.etag,
        'x-kinloom-revision': String(feed.headRevisionId),
        'cache-control': feed.isPrivateCache ? 'private, no-cache' : 'public, max-age=300, must-revalidate',
        vary: 'Cookie, Authorization',
        'x-robots-tag': 'noindex, nofollow',
        'referrer-policy': 'no-referrer',
      };

      if (feed.status === 'not_modified') {
        telemetry?.setCacheStatus('not_modified');
        return new Response(null, { status: 304, headers });
      }

      telemetry?.setCacheStatus('hit');
      return new Response(feed.body, {
        status: 200,
        headers: {
          ...headers,
          'content-type': 'text/calendar; charset=utf-8',
          'content-disposition': 'inline; filename="family-milestones.ics"',
        },
      });
    }

    return null;
  };
}
