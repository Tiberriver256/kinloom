import type { BookBackendContext } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createStaticBookBackend, STATIC_BOOK_BACKEND_ID } from './index.js';

function makeCtx(overrides: Partial<BookBackendContext> = {}): BookBackendContext {
  return {
    siteOrigin: 'https://stout.familyloom.org',
    currentContentHash: 'sha256:new-hash',
    publishedContentHash: 'sha256:old-hash',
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

describe('@kinloom/book-backend-static', () => {
  it('reports static_pipeline health with monitored=false and skips live scheduling', async () => {
    const backend = createStaticBookBackend({ outputDir: 'dist/books' });
    expect(backend.id).toBe(STATIC_BOOK_BACKEND_ID);
    expect(backend.kind).toBe('static');
    expect(backend.capabilities.supportsLiveHealth).toBe(false);
    expect(backend.capabilities.supportsSchedule).toBe(false);

    const health = await backend.getHealth(makeCtx());
    expect(health.status).toBe('static_pipeline');
    expect(health.monitored).toBe(false);
    expect(health.contentHashDrift).toBe(true);

    const schedule = await backend.getSchedule(makeCtx());
    expect(schedule.supported).toBe(false);
    expect(schedule.enabled).toBe(false);

    await expect(
      backend.updateSchedule(makeCtx(), { enabled: true, cron: '0 6 * * *', timezone: 'UTC' })
    ).rejects.toThrow(/static/i);
  });

  it('runs inline static builds only when content changed or forced', async () => {
    const runInlineBuild = vi.fn(async () => ({ artifactCount: 3, runId: 'static-1' }));
    const backend = createStaticBookBackend({ outputDir: 'public/books', runInlineBuild });

    const upToDate = await backend.triggerBuild(
      makeCtx({ currentContentHash: 'sha256:same', publishedContentHash: 'sha256:same' })
    );
    expect(upToDate.accepted).toBe(false);
    expect(upToDate.status).toBe('skipped_unchanged');
    expect(runInlineBuild).not.toHaveBeenCalled();

    const built = await backend.triggerBuild(makeCtx());
    expect(built.accepted).toBe(true);
    expect(built.status).toBe('succeeded');
    expect(built.runId).toBe('static-1');
    expect(runInlineBuild).toHaveBeenCalledTimes(1);

    const noRunnerBackend = createStaticBookBackend();
    const idleResult = await noRunnerBackend.triggerBuild(makeCtx());
    expect(idleResult.accepted).toBe(false);
    expect(idleResult.status).toBe('idle');
  });

  it('evaluates change checks, setup readiness, and no-op deployment sync', async () => {
    const backend = createStaticBookBackend();
    const check = await backend.checkForChanges(makeCtx());
    expect(check.needsRebuild).toBe(true);
    expect(check.reason).toBe('content_changed');

    const setup = await backend.inspectSetup(makeCtx());
    expect(setup.ready).toBe(true);

    const sync = await backend.syncDeployment(makeCtx(), {
      targetVersion: '0.143.0',
      preserveSchedule: true,
      dryRun: false,
    });
    expect(sync.updated).toBe(false);
  });
});
