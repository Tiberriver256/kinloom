import type { BookBackendContext } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createCloudflareContainerBookBackend } from './index.js';

function makeCtx(overrides: Partial<BookBackendContext> = {}): BookBackendContext {
  return {
    siteOrigin: 'https://stout.familyloom.org',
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
});
