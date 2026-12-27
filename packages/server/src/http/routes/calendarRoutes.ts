import type { CalendarService } from '../../services/calendarService.js';
import type { HttpRequestContext, HttpRouteHandler } from '../httpPrimitives.js';
import { timeSpan } from '../pluginLifecycle.js';
import { buildConditionalFeedResponse, handleFeedTokenRoutes } from './feedRouteHelpers.js';

export interface CalendarRouteHandlerDeps {
  readonly calendarService: CalendarService;
}

export function createCalendarRouteHandler(deps: CalendarRouteHandlerDeps): HttpRouteHandler {
  const { calendarService } = deps;

  return async (ctx: HttpRequestContext): Promise<Response | null> => {
    const { request, url, pathname, method, auth, telemetry } = ctx;

    const tokenResponse = await handleFeedTokenRoutes(ctx, {
      basePath: '/api/calendar/token',
      feedLabel: 'calendar',
      getToken: (params) => calendarService.getCalendarToken(params),
      rotateToken: (params) => calendarService.rotateCalendarToken(params),
    });
    if (tokenResponse) {
      return tokenResponse;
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

      return buildConditionalFeedResponse(feed, {
        contentType: 'text/calendar; charset=utf-8',
        extraHeaders: {
          'content-disposition': 'inline; filename="family-milestones.ics"',
        },
        telemetry,
      });
    }

    return null;
  };
}
