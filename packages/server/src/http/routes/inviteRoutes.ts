import { z } from 'zod';
import { KinloomHttpError } from '../../errors.js';
import type { AdminService } from '../../services/adminService.js';
import { enforceCsrfOrigin, requireMinRole } from '../authMiddleware.js';
import { type HttpRouteHandler, jsonResponse, readJsonBody } from '../httpPrimitives.js';
import { timeSpan } from '../pluginLifecycle.js';

const PersonalShareInviteBodySchema = z
  .object({
    next: z.string().max(500).optional(),
    label: z.string().trim().min(1).max(120).optional(),
  })
  .optional();

export interface InviteRouteHandlerDeps {
  readonly adminService: AdminService;
}

export function createInviteRouteHandler(deps: InviteRouteHandlerDeps): HttpRouteHandler {
  const { adminService } = deps;

  return async ({ request, url, pathname, method, auth, telemetry }) => {
    if (pathname !== '/api/invites/personal' || method !== 'POST') {
      return null;
    }

    requireMinRole(auth.principal, 'editor', {
      allowAgentScopes: [],
      telemetry,
    });
    enforceCsrfOrigin(request, url, auth.authMethod, telemetry);

    if (auth.principal.kind !== 'user') {
      throw new KinloomHttpError(403, 'FORBIDDEN', 'Only signed-in family members can create invite links.');
    }

    let rawBody: unknown;
    const contentLength = request.headers.get('content-length');
    if (contentLength !== '0') {
      try {
        rawBody = await readJsonBody(request);
      } catch (err) {
        if (!(err instanceof KinloomHttpError && err.code === 'INVALID_JSON')) {
          throw err;
        }
        rawBody = undefined;
      }
    }
    const parsed = PersonalShareInviteBodySchema.parse(rawBody);
    const { email, display_name, role } = auth.principal;

    const result = await timeSpan(telemetry, 'd1', () =>
      adminService.getOrCreatePersonalShareInvite({
        createdBy: email,
        displayName: display_name,
        origin: url.origin,
        nextPath: parsed?.next,
        label: parsed?.label,
        isAdmin: role === 'admin',
      })
    );

    return jsonResponse(result, result.reused ? 200 : 201);
  };
}
