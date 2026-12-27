import { UserRoleSchema } from '@kinloom/core';
import { z } from 'zod';
import type { AdminDocsService } from '../../services/adminDocsService.js';
import type { AdminService } from '../../services/adminService.js';
import type { ChangelogService } from '../../services/changelogService.js';
import type { PluginSettingsService } from '../../services/pluginSettingsService.js';
import type { SiteUpdateService } from '../../services/siteUpdateService.js';
import type { SystemDiagnosticsService } from '../../services/systemDiagnosticsService.js';
import { enforceCsrfOrigin, requireMinRole } from '../authMiddleware.js';
import { decodeSegment, type HttpRouteHandler, jsonResponse, readJsonBody } from '../httpPrimitives.js';
import { timeSpan } from '../pluginLifecycle.js';

const CreateInviteBodySchema = z.object({
  label: z.string(),
  expires_in_days: z.number().int().positive().optional(),
  recipient_email: z.string().optional(),
  personal_note: z.string().max(1000).optional(),
});

const SendInviteEmailBodySchema = z.object({
  recipient_email: z.string(),
  personal_note: z.string().max(1000).optional(),
});

const CreateAgentTokenBodySchema = z.object({
  label: z.string(),
  scope: z.enum(['write_batch', 'read_backup']),
});

const CreateUserBodySchema = z.object({
  email: z.string(),
  display_name: z.string(),
  role: UserRoleSchema,
  send_welcome_email: z.boolean().optional(),
});

const UpdateUserBodySchema = z.object({
  role: UserRoleSchema,
  display_name: z.string().optional(),
});

const BUILTIN_ADMIN_DOMAINS = new Set([
  'system',
  'updates',
  'changelogs',
  'docs',
  'plugin-settings',
  'invites',
  'agent-tokens',
  'users',
]);

export function createAdminRouteHandler(
  adminService: AdminService,
  systemDiagnosticsService?: SystemDiagnosticsService,
  pluginSettingsService?: PluginSettingsService,
  changelogService?: ChangelogService,
  adminDocsService?: AdminDocsService,
  siteUpdateService?: SiteUpdateService
): HttpRouteHandler {
  return async (ctx) => {
    const { request, url, method, segments, auth, telemetry } = ctx;

    if (segments[0] !== 'api' || segments[1] !== 'admin') {
      return null;
    }

    if (!segments[2] || !BUILTIN_ADMIN_DOMAINS.has(segments[2])) {
      return null;
    }

    enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
    requireMinRole(auth.principal, 'admin', {
      adminForbiddenCode: 'ADMIN_REQUIRED',
      telemetry,
      bearerRejected: auth.bearerRejected,
    });
    const adminEmail = auth.principal.kind === 'user' ? auth.principal.email : 'admin';
    const adminDisplayName = auth.principal.kind === 'user' ? auth.principal.display_name : undefined;

    if (segments[2] === 'updates' && siteUpdateService) {
      if (method === 'GET' && segments.length === 3) {
        const status = await siteUpdateService.getStatus();
        return jsonResponse(status, 200);
      }
      if (method === 'POST' && segments.length === 4 && segments[3] === 'check') {
        const status = await siteUpdateService.checkForUpdates();
        return jsonResponse(status, 200);
      }
      if (method === 'PUT' && segments.length === 4 && segments[3] === 'policy') {
        const rawPayload = await readJsonBody(request);
        const status = await siteUpdateService.updatePolicy(rawPayload, adminEmail);
        return jsonResponse(status, 200);
      }
      if (method === 'POST' && segments.length === 4 && segments[3] === 'apply') {
        const rawPayload = await readJsonBody(request);
        const result = await siteUpdateService.applyUpdate(rawPayload, adminEmail, 'admin_panel');
        return jsonResponse(result, 200);
      }
      if (method === 'POST' && segments.length === 4 && segments[3] === 'rollback') {
        const rawPayload = await readJsonBody(request);
        const result = await siteUpdateService.rollback(rawPayload, adminEmail);
        return jsonResponse(result, 200);
      }
    }

    if (segments[2] === 'system' && method === 'GET' && segments.length === 3 && systemDiagnosticsService) {
      const report = await systemDiagnosticsService.getReport();
      return jsonResponse(report, 200);
    }

    if (segments[2] === 'changelogs' && method === 'GET' && segments.length === 3 && changelogService) {
      return jsonResponse(changelogService.getChangelogs(), 200);
    }

    if (segments[2] === 'docs' && method === 'GET' && segments.length === 3 && adminDocsService) {
      return jsonResponse(adminDocsService.getDocs(), 200);
    }

    if (segments[2] === 'plugin-settings' && pluginSettingsService) {
      if (method === 'GET' && segments.length === 3) {
        const plugins = await timeSpan(telemetry, 'd1', () => pluginSettingsService.listPluginSettings());
        return jsonResponse({ plugins }, 200);
      }
      if (method === 'PUT' && segments.length === 4) {
        const pluginId = decodeSegment(segments[3]);
        const rawPayload = await readJsonBody(request);
        const plugin = await timeSpan(telemetry, 'd1', () =>
          pluginSettingsService.updatePluginSettings({
            pluginId,
            rawPayload,
            updatedBy: adminEmail,
          })
        );
        return jsonResponse({ plugin }, 200);
      }
    }

    if (segments[2] === 'invites') {
      if (method === 'GET' && segments.length === 3) {
        const invites = await timeSpan(telemetry, 'd1', () => adminService.listInvites());
        return jsonResponse({ invites }, 200);
      }
      if (method === 'POST' && segments.length === 3) {
        const body = CreateInviteBodySchema.parse(await readJsonBody(request));
        const created = await timeSpan(telemetry, 'd1', () =>
          adminService.createInvite({
            label: body.label,
            expires_in_days: body.expires_in_days,
            createdBy: adminEmail,
            senderName: adminDisplayName,
            origin: url.origin,
            recipient_email: body.recipient_email,
            personal_note: body.personal_note,
          })
        );
        return jsonResponse(created, 201);
      }
      if (method === 'POST' && segments.length === 5 && segments[4] === 'send') {
        const body = SendInviteEmailBodySchema.parse(await readJsonBody(request));
        const result = await timeSpan(telemetry, 'd1', () =>
          adminService.sendInviteEmail({
            token: decodeSegment(segments[3]),
            recipient_email: body.recipient_email,
            personal_note: body.personal_note,
            senderEmail: adminEmail,
            senderName: adminDisplayName,
            origin: url.origin,
          })
        );
        return jsonResponse(result, 200);
      }
      if (method === 'DELETE' && segments.length === 4) {
        await timeSpan(telemetry, 'd1', () =>
          adminService.revokeInvite({ token: decodeSegment(segments[3]) })
        );
        return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
      }
    }

    if (segments[2] === 'agent-tokens') {
      if (method === 'GET' && segments.length === 3) {
        const tokens = await timeSpan(telemetry, 'd1', () => adminService.listAgentTokens());
        return jsonResponse({ tokens }, 200);
      }
      if (method === 'POST' && segments.length === 3) {
        const body = CreateAgentTokenBodySchema.parse(await readJsonBody(request));
        const created = await timeSpan(telemetry, 'd1', () =>
          adminService.createAgentToken({
            label: body.label,
            scope: body.scope,
            createdBy: adminEmail,
          })
        );
        return jsonResponse(created, 201);
      }
      if (method === 'DELETE' && segments.length === 4) {
        await timeSpan(telemetry, 'd1', () =>
          adminService.revokeAgentToken({ tokenId: decodeSegment(segments[3]) })
        );
        return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
      }
    }

    if (segments[2] === 'users') {
      if (method === 'GET' && segments.length === 3) {
        const users = await timeSpan(telemetry, 'd1', () => adminService.listUsers());
        return jsonResponse({ users }, 200);
      }
      if (method === 'POST' && segments.length === 3) {
        const body = CreateUserBodySchema.parse(await readJsonBody(request));
        const result = await timeSpan(telemetry, 'd1', () =>
          adminService.createUserWithDelivery({
            email: body.email,
            display_name: body.display_name,
            role: body.role,
            addedBy: adminEmail,
            addedByName: adminDisplayName,
            origin: url.origin,
            send_welcome_email: body.send_welcome_email,
          })
        );
        return jsonResponse(
          {
            user: result.user,
            email_sent: result.email_sent,
            ...(result.email_error ? { email_error: result.email_error } : {}),
          },
          201
        );
      }
      if (method === 'PATCH' && segments.length === 4) {
        const body = UpdateUserBodySchema.parse(await readJsonBody(request));
        const user = await timeSpan(telemetry, 'd1', () =>
          adminService.updateUser({
            email: decodeSegment(segments[3]),
            role: body.role,
            display_name: body.display_name,
          })
        );
        return jsonResponse({ user }, 200);
      }
      if (method === 'DELETE' && segments.length === 4) {
        await timeSpan(telemetry, 'd1', () => adminService.deleteUser({ email: decodeSegment(segments[3]) }));
        return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
      }
    }

    return null;
  };
}
