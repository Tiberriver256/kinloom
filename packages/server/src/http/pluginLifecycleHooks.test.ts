import type {
  KinloomServerPluginScheduledContext,
  PluginDatabaseFactory,
  PluginDatabasePort,
  PluginRouteMinRole,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import type { SecurityTelemetryLogRecord } from '../plugins/securityTelemetry.js';
import { createWorkersObservabilityPlugin } from '../plugins/workersObservability.js';
import { createSyntheticSiteConfig } from '../testing/adapterContractSuite.js';
import { enforceCsrfOrigin } from './authMiddleware.js';
import {
  createPluginSigningKeyDeriver,
  hasScheduledPlugins,
  hasSecurityEventEmitter,
  type KinloomServerPlugin,
  normalizeServerRouteTemplate,
  runPluginScheduledHooks,
  runPluginUserDeletedHooks,
} from './pluginLifecycle.js';
import { createKinloomServer, validateAndCompilePluginRoutes } from './router.js';
import { PROD_SESSION_COOKIE_NAME, signSessionToken } from './session.js';

const ORIGIN = 'https://alder.example.test';
const FOREIGN_ORIGIN = 'https://mail-proxy.example.net';
const SECRET = 'kinloom-plugin-lifecycle-secret-2026-abcdef123456';

function createStubPluginDb(label: string): PluginDatabasePort {
  return {
    adapterKind: 'stub',
    namespace: label,
    first: async () => null,
    query: async () => [],
    run: async () => ({ success: true, changes: 0 }),
    batch: async () => [],
  };
}

describe('Plugin lifecycle hooks, csrfExempt, signing key deriver & digest telemetry (R2.0 + P2a.1)', () => {
  describe('csrfExempt validation and enforcement', () => {
    it('allows csrfExempt: true strictly when minRole is public and rejects all other roles', () => {
      const publicPlugin: KinloomServerPlugin = {
        id: 'digest-public',
        name: 'Digest Public',
        routes: [
          {
            method: 'POST',
            pathPrefix: '/api/plugins/weekly-digest/unsubscribe',
            minRole: 'public',
            csrfExempt: true,
            handle: async () => new Response('ok'),
          },
        ],
      };

      expect(() => validateAndCompilePluginRoutes([publicPlugin])).not.toThrow();

      const disallowedRoles: readonly PluginRouteMinRole[] = ['archive_read', 'viewer', 'editor', 'admin'];
      for (const role of disallowedRoles) {
        const invalidPlugin: KinloomServerPlugin = {
          id: `invalid-${role}`,
          name: `Invalid ${role}`,
          routes: [
            {
              method: 'POST',
              pathPrefix: `/api/plugins/test-${role}/action`,
              minRole: role,
              csrfExempt: true,
              handle: async () => new Response('ok'),
            },
          ],
        };

        expect(() => validateAndCompilePluginRoutes([invalidPlugin])).toThrow(
          new RegExp(`csrfExempt: true.*only allowed when minRole is 'public'.*got '${role}'`)
        );
      }
    });

    it('permits cross-origin POST on public csrfExempt routes while enforcing CSRF on non-exempt public routes', async () => {
      const siteConfig = createSyntheticSiteConfig();
      const ports = createInMemoryServerPorts(siteConfig);
      await ports.repository.upsertUser({
        email: 'member@alder.example.test',
        display_name: 'Member',
        role: 'editor',
        added_by: 'bootstrap',
        added_at: ports.clock.nowIso(),
        last_login_at: null,
      });

      const securityRecords: SecurityTelemetryLogRecord[] = [];
      const observabilityPlugin = createWorkersObservabilityPlugin({
        emitServerTiming: false,
        securityTelemetry: {
          enabled: true,
          sink: (record) => {
            securityRecords.push(record);
          },
        },
      });

      const digestPlugin: KinloomServerPlugin = {
        id: 'weekly-digest-test',
        name: 'Weekly Digest Test',
        routes: [
          {
            method: 'POST',
            pathPrefix: '/api/plugins/weekly-digest/unsubscribe',
            minRole: 'public',
            csrfExempt: true,
            handle: async () => new Response(JSON.stringify({ unsubscribed: true }), { status: 200 }),
          },
          {
            method: 'POST',
            pathPrefix: '/api/plugins/weekly-digest/resubscribe',
            minRole: 'public',
            handle: async () => new Response(JSON.stringify({ resubscribed: true }), { status: 200 }),
          },
        ],
      };

      const server = createKinloomServer({
        siteConfig,
        ports: { ...ports, plugins: [observabilityPlugin, digestPlugin] },
        sessionSecret: SECRET,
      });

      const sessionToken = await signSessionToken({
        secret: SECRET,
        clock: ports.clock,
        ttlSeconds: 3600,
        payload: {
          kind: 'user',
          email: 'member@alder.example.test',
          display_name: 'Member',
          role: 'editor',
        },
      });
      const cookieHeader = `${PROD_SESSION_COOKIE_NAME}=${sessionToken}`;

      // Cross-origin anonymous POST to csrfExempt public route succeeds (RFC 8058 mail proxy)
      const anonUnsubRes = await server.fetch(
        new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
          method: 'POST',
          headers: { origin: FOREIGN_ORIGIN },
          body: 'List-Unsubscribe=One-Click',
        })
      );
      expect(anonUnsubRes.status).toBe(200);
      expect(await anonUnsubRes.json()).toEqual({ unsubscribed: true });

      // Cross-origin cookie-bearing POST to csrfExempt public route also succeeds
      const cookieUnsubRes = await server.fetch(
        new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
          method: 'POST',
          headers: { origin: FOREIGN_ORIGIN, cookie: cookieHeader },
        })
      );
      expect(cookieUnsubRes.status).toBe(200);

      // Cross-origin POST to non-exempt public route (e.g. /resubscribe) is rejected with 403
      const crossOriginResubRes = await server.fetch(
        new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
          method: 'POST',
          headers: { origin: FOREIGN_ORIGIN },
        })
      );
      expect(crossOriginResubRes.status).toBe(403);
      expect(securityRecords.some((r) => r.event_type === 'csrf.rejected')).toBe(true);

      // Same-origin POST to non-exempt public route succeeds
      const sameOriginResubRes = await server.fetch(
        new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
          method: 'POST',
          headers: { origin: ORIGIN },
        })
      );
      expect(sameOriginResubRes.status).toBe(200);

      // Direct enforceCsrfOrigin honors explicit csrfExempt option
      expect(() =>
        enforceCsrfOrigin(
          new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
            method: 'POST',
            headers: { origin: FOREIGN_ORIGIN },
          }),
          new URL(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`),
          'cookie',
          undefined,
          { csrfExempt: true }
        )
      ).not.toThrow();
    });
  });

  describe('runPluginScheduledHooks', () => {
    it('isolates per-plugin sync/async errors and buildContext failures while running remaining plugins', async () => {
      const siteConfig = createSyntheticSiteConfig();
      const ports = createInMemoryServerPorts(siteConfig);
      const executed: string[] = [];
      const errors: Array<{ pluginId: string; message: string }> = [];

      const plugins: KinloomServerPlugin[] = [
        { id: 'no-cron', name: 'No Cron' },
        {
          id: 'plugin-a',
          name: 'Plugin A',
          onScheduled: async (ctx) => {
            executed.push(`a:${ctx.cron}:${ctx.scheduledTime}`);
          },
        },
        {
          id: 'plugin-throws-async',
          name: 'Plugin Throws Async',
          onScheduled: async () => {
            throw new Error('async boom');
          },
        },
        {
          id: 'plugin-ctx-fails',
          name: 'Plugin Context Fails',
          onScheduled: async () => {
            executed.push('should-not-run');
          },
        },
        {
          id: 'plugin-b',
          name: 'Plugin B',
          onScheduled: async (ctx) => {
            executed.push(`b:${ctx.mode}`);
          },
        },
      ];

      expect(hasScheduledPlugins([{ id: 'plain', name: 'Plain' }])).toBe(false);
      expect(hasScheduledPlugins(plugins)).toBe(true);

      await runPluginScheduledHooks(
        plugins,
        (plugin): KinloomServerPluginScheduledContext => {
          if (plugin.id === 'plugin-ctx-fails') {
            throw new Error('context build boom');
          }
          return {
            cron: '0 * * * *',
            scheduledTime: 1_796_472_000_000,
            siteConfig,
            ports,
            mode: 'private',
            siteOrigin: ORIGIN,
          };
        },
        (pluginId, error) => {
          errors.push({
            pluginId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      );

      expect(executed).toEqual(['a:0 * * * *:1796472000000', 'b:private']);
      expect(errors).toEqual([
        { pluginId: 'plugin-throws-async', message: 'async boom' },
        { pluginId: 'plugin-ctx-fails', message: 'context build boom' },
      ]);

      // Throwing onPluginError reporter must never crash the runner
      await expect(
        runPluginScheduledHooks(
          [plugins[2]!],
          () => ({
            cron: '0 * * * *',
            scheduledTime: 1_796_472_000_000,
            siteConfig,
            ports,
            mode: 'private',
          }),
          () => {
            throw new Error('reporter boom');
          }
        )
      ).resolves.toBeUndefined();
    });
  });

  describe('runPluginUserDeletedHooks and Admin user deletion wiring', () => {
    it('isolates plugin failures, normalizes email, and injects per-plugin pluginDb', async () => {
      const received: Array<{ pluginId: string; email: string; deletedAt: string; ns?: string | undefined }> =
        [];
      const reportedErrors: string[] = [];

      const pluginDatabaseFactory: PluginDatabaseFactory = {
        adapterKind: 'stub',
        forPlugin: (_pluginId, namespace) => createStubPluginDb(namespace),
      };

      const plugins: KinloomServerPlugin[] = [
        {
          id: 'digest',
          name: 'Digest',
          databaseNamespace: 'weekly_digest',
          onUserDeleted: async (event) => {
            received.push({
              pluginId: 'digest',
              email: event.email,
              deletedAt: event.deletedAt,
              ns: event.pluginDb?.namespace,
            });
          },
        },
        {
          id: 'failing-plugin',
          name: 'Failing',
          onUserDeleted: async () => {
            throw new Error('cleanup failed');
          },
        },
        {
          id: 'secondary',
          name: 'Secondary',
          onUserDeleted: async (event) => {
            received.push({
              pluginId: 'secondary',
              email: event.email,
              deletedAt: event.deletedAt,
              ns: event.pluginDb?.namespace,
            });
          },
        },
      ];

      await runPluginUserDeletedHooks(
        plugins,
        { email: '  Alex.Jones@Example.TEST ', deletedAt: '2026-12-05T18:00:00.000Z' },
        {
          pluginDatabaseFactory,
          onPluginError: (pluginId) => {
            reportedErrors.push(pluginId);
          },
        }
      );

      expect(received).toEqual([
        {
          pluginId: 'digest',
          email: 'alex.jones@example.test',
          deletedAt: '2026-12-05T18:00:00.000Z',
          ns: 'weekly_digest',
        },
        {
          pluginId: 'secondary',
          email: 'alex.jones@example.test',
          deletedAt: '2026-12-05T18:00:00.000Z',
          ns: undefined,
        },
      ]);
      expect(reportedErrors).toEqual(['failing-plugin']);
    });

    it('invokes onUserDeleted when DELETE /api/admin/users/:email removes a user and isolates hook errors', async () => {
      const siteConfig = createSyntheticSiteConfig();
      const ports = createInMemoryServerPorts(siteConfig);
      await ports.repository.upsertUser({
        email: 'admin@alder.example.test',
        display_name: 'Admin',
        role: 'admin',
        added_by: 'bootstrap',
        added_at: ports.clock.nowIso(),
        last_login_at: null,
      });
      await ports.repository.upsertUser({
        email: 'departing@alder.example.test',
        display_name: 'Departing',
        role: 'editor',
        added_by: 'admin@alder.example.test',
        added_at: ports.clock.nowIso(),
        last_login_at: null,
      });

      const deletedEvents: Array<{ email: string; deletedAt: string; namespace?: string | undefined }> = [];
      const onPluginError = vi.fn();

      const server = createKinloomServer({
        siteConfig,
        ports: {
          ...ports,
          pluginDatabaseFactory: {
            adapterKind: 'stub',
            forPlugin: (_pluginId, namespace) => createStubPluginDb(namespace),
          },
          plugins: [
            {
              id: 'broken-cleaner',
              name: 'Broken Cleaner',
              onUserDeleted: async () => {
                throw new Error('non-fatal cleanup error');
              },
            },
            {
              id: 'weekly-digest',
              name: 'Weekly Digest',
              databaseNamespace: 'weekly_digest',
              onUserDeleted: async (event) => {
                deletedEvents.push({
                  email: event.email,
                  deletedAt: event.deletedAt,
                  namespace: event.pluginDb?.namespace,
                });
              },
            },
          ],
        },
        sessionSecret: SECRET,
        onPluginError,
      });

      const adminToken = await signSessionToken({
        secret: SECRET,
        clock: ports.clock,
        ttlSeconds: 3600,
        payload: {
          kind: 'user',
          email: 'admin@alder.example.test',
          display_name: 'Admin',
          role: 'admin',
        },
      });
      const adminCookie = `${PROD_SESSION_COOKIE_NAME}=${adminToken}`;

      const res = await server.fetch(
        new Request(`${ORIGIN}/api/admin/users/${encodeURIComponent('departing@alder.example.test')}`, {
          method: 'DELETE',
          headers: { cookie: adminCookie, origin: ORIGIN },
        })
      );

      expect(res.status).toBe(204);
      expect(deletedEvents).toEqual([
        {
          email: 'departing@alder.example.test',
          deletedAt: ports.clock.nowIso(),
          namespace: 'weekly_digest',
        },
      ]);
      expect(onPluginError).toHaveBeenCalledTimes(1);
      expect(onPluginError.mock.calls[0]?.[0]).toBe('broken-cleaner');
    });
  });

  describe('createPluginSigningKeyDeriver', () => {
    it('derives deterministic, domain-separated HMAC-SHA256 keys and validates inputs', async () => {
      const deriverA = createPluginSigningKeyDeriver(SECRET, 'weekly-digest');
      const deriverA2 = createPluginSigningKeyDeriver(SECRET, ' weekly-digest ');
      const deriverB = createPluginSigningKeyDeriver(SECRET, 'other-plugin');
      const deriverOtherSecret = createPluginSigningKeyDeriver(`${SECRET}-rotated`, 'weekly-digest');

      const key1 = await deriverA();
      const key2 = await deriverA2('default');
      const keyUnsub = await deriverA('unsub');
      const keyB = await deriverB();
      const keyRotated = await deriverOtherSecret();

      expect(key1).toBe(key2);
      expect(key1.length).toBeGreaterThanOrEqual(40);
      expect(key1).not.toBe(keyUnsub);
      expect(key1).not.toBe(keyB);
      expect(key1).not.toBe(keyRotated);

      expect(() => createPluginSigningKeyDeriver('short', 'weekly-digest')).toThrow(RangeError);
      expect(() => createPluginSigningKeyDeriver(SECRET, '   ')).toThrow(RangeError);
    });
  });

  describe('normalizeServerRouteTemplate and digest security events', () => {
    it('normalizes batch and revision digest-metadata routes to bounded templates', () => {
      expect(normalizeServerRouteTemplate('/api/batches/bat_abc123/digest-metadata')).toBe(
        '/api/batches/:id/digest-metadata'
      );
      expect(normalizeServerRouteTemplate('/api/revisions/rev_987654/digest-metadata')).toBe(
        '/api/revisions/:id/digest-metadata'
      );
    });

    it('emits all 4 digest security event variants through observability telemetry', async () => {
      const siteConfig = createSyntheticSiteConfig();
      const ports = createInMemoryServerPorts(siteConfig);
      const records: SecurityTelemetryLogRecord[] = [];

      const observabilityPlugin = createWorkersObservabilityPlugin({
        emitServerTiming: false,
        securityTelemetry: {
          enabled: true,
          sink: (record) => {
            records.push(record);
          },
        },
      });

      const emitterPlugin: KinloomServerPlugin = {
        id: 'digest-telemetry-emitter',
        name: 'Digest Telemetry Emitter',
        routes: [
          {
            method: 'POST',
            pathPrefix: '/api/plugins/weekly-digest/emit-test',
            minRole: 'public',
            csrfExempt: true,
            handle: async (ctx) => {
              if (hasSecurityEventEmitter(ctx)) {
                ctx.emitSecurityEvent({
                  type: 'digest.unsubscribe.invalid_token',
                  status: 400,
                  reason: 'invalid_signature',
                });
                ctx.emitSecurityEvent({
                  type: 'digest.webhook.invalid_signature',
                  status: 401,
                  reason: 'timestamp_out_of_window',
                });
                ctx.emitSecurityEvent({
                  type: 'digest.send.triggered',
                  status: 202,
                  reason: 'manual',
                });
                ctx.emitSecurityEvent({
                  type: 'digest.privacy.withheld',
                  status: 200,
                  reason: 'living_name_matched',
                });
              }
              return new Response('ok', { status: 200 });
            },
          },
        ],
      };

      const server = createKinloomServer({
        siteConfig,
        ports: { ...ports, plugins: [observabilityPlugin, emitterPlugin] },
        sessionSecret: SECRET,
      });

      const res = await server.fetch(
        new Request(`${ORIGIN}/api/plugins/weekly-digest/emit-test`, { method: 'POST' })
      );
      expect(res.status).toBe(200);

      expect(records.map((r) => [r.event_type, r.reason, r.status])).toEqual([
        ['digest.unsubscribe.invalid_token', 'invalid_signature', 400],
        ['digest.webhook.invalid_signature', 'timestamp_out_of_window', 401],
        ['digest.send.triggered', 'manual', 202],
        ['digest.privacy.withheld', 'living_name_matched', 200],
      ]);
    });
  });
});
