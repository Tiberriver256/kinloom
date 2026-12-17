import type { BookBackendContext } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createCloudflareContainerBookBackend } from './index.js';

function makeCtx(overrides: Partial<BookBackendContext> = {}): BookBackendContext {
  return {
    siteOrigin: 'https://alder.example.com',
    currentContentHash: 'sha256:current',
    publishedContentHash: 'sha256:old',
    engineVersion: '2.0.0',
    publishedEngineVersion: '2.0.0',
    pluginVersion: '0.142.0',
    syncedPluginVersion: '0.142.0',
    lastBuildAt: '2026-12-08T06:00:00Z',
    lastBuildStatus: 'succeeded',
    nowIso: '2026-12-09T12:00:00Z',
    ...overrides,
  };
}

describe('@kinloom/book-backend-cloudflare-container', () => {
  it('supports manual trigger, schedule read/update, health monitoring, setup check, and deployment sync', async () => {
    let schedule = { enabled: true, cron: '0 6 * * *', timezone: 'UTC' };
    let containerVersion = '0.141.0';

    const containerBinding = {
      fetch: vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/internal/book/build')) {
          return new Response(JSON.stringify({ runId: 'ctr-1', status: 'queued' }), { status: 202 });
        }
        if (url.endsWith('/internal/book/schedule') && init?.method === 'PUT') {
          schedule = JSON.parse(String(init.body)) as typeof schedule;
          return new Response(JSON.stringify(schedule), { status: 200 });
        }
        if (url.endsWith('/internal/book/schedule')) {
          return new Response(JSON.stringify(schedule), { status: 200 });
        }
        if (url.endsWith('/internal/book/health')) {
          return new Response(
            JSON.stringify({
              ok: true,
              typstVersion: '0.13.1',
              pluginVersion: containerVersion,
              lastBuildAt: '2026-12-09T06:00:00Z',
              lastBuildStatus: 'succeeded',
            }),
            { status: 200 }
          );
        }
        if (url.endsWith('/internal/book/sync')) {
          const body = JSON.parse(String(init?.body)) as { targetVersion: string };
          containerVersion = body.targetVersion;
          return new Response(JSON.stringify({ updated: true }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      }),
    };

    const backend = createCloudflareContainerBookBackend({ containerBinding });

    const check = await backend.checkForChanges(makeCtx());
    expect(check.needsRebuild).toBe(true);

    const trigger = await backend.triggerBuild(makeCtx());
    expect(trigger.accepted).toBe(true);
    expect(trigger.runId).toBe('ctr-1');

    const beforeSched = await backend.getSchedule(makeCtx());
    expect(beforeSched.cron).toBe('0 6 * * *');

    const updatedSched = await backend.updateSchedule(makeCtx(), {
      enabled: true,
      cron: '0 3 * * *',
      timezone: 'UTC',
    });
    expect(updatedSched.cron).toBe('0 3 * * *');

    const healthBefore = await backend.getHealth(
      makeCtx({ currentContentHash: 'sha256:same', publishedContentHash: 'sha256:same' })
    );
    expect(healthBefore.monitored).toBe(true);
    expect(healthBefore.pluginVersionDrift).toBe(true);
    expect(healthBefore.status).toBe('degraded');

    const sync = await backend.syncDeployment(makeCtx(), {
      targetVersion: '0.142.0',
      preserveSchedule: true,
      dryRun: false,
    });
    expect(sync.updated).toBe(true);

    const healthAfter = await backend.getHealth(
      makeCtx({ currentContentHash: 'sha256:same', publishedContentHash: 'sha256:same' })
    );
    expect(healthAfter.pluginVersionDrift).toBe(false);
    expect(healthAfter.status).toBe('healthy');

    const setup = await backend.inspectSetup(makeCtx());
    expect(setup.ready).toBe(true);
  });

  it('reports unconfigured state cleanly when neither binding nor URL is provided', async () => {
    const backend = createCloudflareContainerBookBackend();
    const health = await backend.getHealth(makeCtx());
    expect(health.status).toBe('unconfigured');
    const setup = await backend.inspectSetup(makeCtx());
    expect(setup.ready).toBe(false);
    const trigger = await backend.triggerBuild(makeCtx());
    expect(trigger.accepted).toBe(false);
  });

  it('rejects insecure, private, local, credentialed, and query/hash container URLs before calling fetchImpl', async () => {
    const invalidUrls = [
      'http://127.0.0.1:18080/CANARY_SSRF_MARKER',
      'http://book-publisher.example.workers.dev',
      'https://127.0.0.1:8443',
      'https://[::1]/container',
      'https://localhost/container',
      'https://sub.localhost/container',
      'https://localhost./container',
      'https://book.internal',
      'https://book.local',
      'https://intranet',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5',
      'https://172.16.0.10',
      'https://192.168.1.25',
      'https://100.64.0.1',
      'https://0.0.0.0',
      'https://[fc00::1]',
      'https://[fd12:3456:789a::1]',
      'https://[fe80::1]',
      'https://[::ffff:127.0.0.1]',
      'https://[::ffff:7f00:1]',
      'https://[::ffff:169.254.169.254]',
      'https://[64:ff9b::127.0.0.1]',
      'https://[2002:7f00:0001::1]',
      'https://0x7f000001',
      'https://2130706433',
      'https://0177.0.0.1',
      'https://012.0.0.1',
      'https://127.1',
      'https://user:pass@book-publisher.example.workers.dev',
      'https://book-publisher.example.workers.dev?next=http://127.0.0.1',
      'https://book-publisher.example.workers.dev#fragment',
      'not-a-valid-url',
    ];

    for (const badUrl of invalidUrls) {
      const fetchImpl = vi.fn<typeof fetch>();
      const backend = createCloudflareContainerBookBackend({
        containerUrl: badUrl,
        authToken: 'canary-bearer-token-marker-12345',
        fetchImpl,
      });

      await expect(backend.triggerBuild(makeCtx()), `triggerBuild must reject ${badUrl}`).rejects.toThrow();
      await expect(backend.getSchedule(makeCtx()), `getSchedule must reject ${badUrl}`).rejects.toThrow();
      await expect(
        backend.updateSchedule(makeCtx(), { enabled: true, cron: '0 6 * * *', timezone: 'UTC' }),
        `updateSchedule must reject ${badUrl}`
      ).rejects.toThrow();
      await expect(
        backend.syncDeployment(makeCtx(), {
          targetVersion: '0.156.0',
          preserveSchedule: true,
          dryRun: false,
        }),
        `syncDeployment must reject ${badUrl}`
      ).rejects.toThrow();

      const health = await backend.getHealth(makeCtx());
      expect(health.status, `getHealth must report unhealthy for ${badUrl}`).toBe('unhealthy');
      expect(fetchImpl, `fetchImpl must never be called for ${badUrl}`).not.toHaveBeenCalled();
    }
  });

  it('allows valid HTTPS public hostnames, normalizes trailing slashes, passes redirect: error, and rejects 3xx redirects', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      expect(init?.redirect).toBe('error');
      const headers = new Headers(init?.headers);
      expect(headers.get('Authorization')).toBe('Bearer valid-container-token-12345');
      if (url === 'https://book-publisher.example.workers.dev/internal/book/build') {
        return new Response(JSON.stringify({ runId: 'ctr-https-1', status: 'queued' }), { status: 202 });
      }
      if (url === 'https://book-publisher.example.workers.dev/internal/book/schedule') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1:18080/internal-redirect' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const backend = createCloudflareContainerBookBackend({
      containerUrl: 'https://book-publisher.example.workers.dev///',
      authToken: 'valid-container-token-12345',
      fetchImpl,
    });

    const trigger = await backend.triggerBuild(makeCtx());
    expect(trigger.accepted).toBe(true);
    expect(trigger.runId).toBe('ctr-https-1');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await expect(backend.getSchedule(makeCtx())).rejects.toThrow(/redirect/i);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
