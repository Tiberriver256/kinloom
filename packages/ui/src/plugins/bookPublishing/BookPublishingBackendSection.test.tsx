/** @vitest-environment jsdom */
import type {
  BookBackendHealthReport,
  BookBackendSetupReport,
  BookBackendSyncDeploymentResult,
  BookBackendTriggerResult,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type BookPublishingClient,
  createHttpBookPublishingClient,
} from '../../adapters/bookPublishingClient.js';
import {
  formatBackendKindLabel,
  formatShortHash,
  parseUiBookBackendHealth,
  parseUiBookBackendSchedule,
  parseUiBookBackendSetup,
  parseUiBookBackendSync,
  parseUiBookBackendTrigger,
  parseUiBookPrebuiltResponse,
  type UiBookBackendScheduleResponse,
  type UiBookPrebuiltResponse,
} from '../../lib/bookBackendModel.js';
import { BookDownloadPage } from './BookDownloadPage.js';
import { BookPublishingBackendSection } from './BookPublishingBackendSection.js';
import { BookPublishingProvider } from './BookPublishingContext.js';
import { PrebuiltBookEditionsSection } from './PrebuiltBookEditionsSection.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let activeContainer: HTMLDivElement | null = null;
let activeRoot: Root | null = null;

async function mount(node: React.ReactNode): Promise<HTMLDivElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  activeContainer = container;
  activeRoot = root;
  await act(async () => {
    root.render(node);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return container;
}

afterEach(async () => {
  if (activeRoot) {
    await act(async () => {
      activeRoot?.unmount();
    });
  }
  activeContainer?.remove();
  activeContainer = null;
  activeRoot = null;
});

function makeBaseClient(overrides: Partial<BookPublishingClient> = {}): BookPublishingClient {
  return {
    getStatus: vi.fn(async () => null),
    compileBook: vi.fn(async () => {
      throw new Error('unused');
    }),
    estimateCost: vi.fn(async () => {
      throw new Error('unused');
    }),
    submitPrintJob: vi.fn(async () => {
      throw new Error('unused');
    }),
    getJobStatus: vi.fn(async () => {
      throw new Error('unused');
    }),
    ...overrides,
  };
}

const sampleHealth: BookBackendHealthReport = {
  backendId: 'github-actions',
  backendKind: 'github-actions',
  status: 'healthy',
  monitored: true,
  summary: 'Workflow active; last build succeeded.',
  checkedAt: '2026-12-09T12:00:00.000Z',
  lastBuildAt: '2026-12-09T06:00:00.000Z',
  lastBuildStatus: 'succeeded',
  contentHashDrift: true,
  pluginVersionDrift: true,
  deployedPluginVersion: '0.141.0',
  expectedPluginVersion: '0.142.0',
  checks: [],
};

const sampleSetup: BookBackendSetupReport = {
  backendId: 'github-actions',
  backendKind: 'github-actions',
  ready: false,
  summary: '1 setup warning detected.',
  checkedAt: '2026-12-09T12:00:00.000Z',
  checks: [
    {
      id: 'workflow-file',
      label: 'GitHub Actions workflow YAML',
      status: 'pass',
      detail: 'Found .github/workflows/kinloom-book-publish.yml',
    },
    {
      id: 'ci-token',
      label: 'KINLOOM_BOOK_CI_TOKEN secret',
      status: 'warn',
      detail: 'Plugin version drift detected.',
      remediation: 'Click Sync Workflow / Container to update to v0.142.0.',
    },
  ],
};

const sampleSchedule: UiBookBackendScheduleResponse = {
  backendId: 'github-actions',
  backendKind: 'github-actions',
  schedule: {
    supported: true,
    enabled: true,
    cron: '0 6 * * *',
    timezone: 'UTC',
    description: 'Daily at 06:00 UTC',
    lastRunAt: '2026-12-09T06:00:00.000Z',
    nextRunAt: '2026-12-10T06:00:00.000Z',
    source: '.github/workflows/kinloom-book-publish.yml',
  },
};

describe('BookPublishingBackendSection (Admin-only 5 controls)', () => {
  it('renders health, setup preflight, schedule editor, manual trigger, and deployment sync for live backend', async () => {
    const triggerMock = vi.fn(
      async (): Promise<BookBackendTriggerResult> => ({
        accepted: true,
        status: 'queued',
        runId: 'run-42',
        runUrl: 'https://github.com/org/repo/actions/runs/42',
        message: 'Dispatched GitHub Actions book publish workflow.',
        triggeredAt: '2026-12-09T12:05:00.000Z',
      })
    );
    const updateScheduleMock = vi.fn(
      async (input): Promise<UiBookBackendScheduleResponse> => ({
        ...sampleSchedule,
        schedule: { ...sampleSchedule.schedule, cron: input.cron, enabled: input.enabled },
      })
    );
    const syncMock = vi.fn(
      async (): Promise<BookBackendSyncDeploymentResult> => ({
        updated: true,
        targetVersion: '0.142.0',
        previousVersion: '0.141.0',
        targetResource: '.github/workflows/kinloom-book-publish.yml',
        summary: 'Updated workflow YAML to v0.142.0.',
        syncedAt: '2026-12-09T12:06:00.000Z',
      })
    );

    const client = makeBaseClient({
      getBackendHealth: vi.fn(async () => sampleHealth),
      getBackendSetup: vi.fn(async () => sampleSetup),
      getBackendSchedule: vi.fn(async () => sampleSchedule),
      updateBackendSchedule: updateScheduleMock,
      triggerBackendBuild: triggerMock,
      syncBackendDeployment: syncMock,
    });

    const container = await mount(
      <BookPublishingProvider client={client}>
        <BookPublishingBackendSection idPrefix="test" />
      </BookPublishingProvider>
    );

    expect(container.querySelector('[data-testid="bp-backend-health-status"]')?.textContent).toBe('Healthy');
    expect(container.textContent).toContain('Rebuild Needed');
    expect(container.textContent).toContain('Update Available');
    expect(container.querySelector('[data-testid="bp-setup-check-workflow-file"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="bp-setup-check-ci-token"]')?.textContent).toContain(
      'Sync Workflow / Container'
    );

    // 1. Trigger build manually
    const triggerBtn = container.querySelector<HTMLButtonElement>('[data-testid="bp-backend-trigger-btn"]');
    expect(triggerBtn).not.toBeNull();
    await act(async () => {
      triggerBtn?.click();
    });
    expect(triggerMock).toHaveBeenCalledWith({ force: false });
    expect(container.querySelector('[data-testid="bp-backend-feedback"]')?.textContent).toContain(
      'Dispatched'
    );

    // 2. Preset schedule defaults to daily and hides raw cron input until Custom is selected
    const presetSelect = container.querySelector<HTMLSelectElement>(
      '[data-testid="bp-backend-schedule-preset"]'
    );
    expect(presetSelect?.value).toBe('daily');
    expect(container.querySelector('[data-testid="bp-backend-cron-input"]')).toBeNull();
    const scheduleTechDetails = container.querySelector<HTMLDetailsElement>(
      '[data-testid="bp-backend-schedule-tech-details"]'
    );
    expect(scheduleTechDetails).not.toBeNull();
    expect(scheduleTechDetails?.open).toBe(false);

    const saveScheduleBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="bp-backend-schedule-save-btn"]'
    );
    await act(async () => {
      saveScheduleBtn?.click();
    });
    expect(updateScheduleMock).toHaveBeenCalledWith({
      enabled: true,
      cron: '0 6 * * *',
      timezone: 'UTC',
    });

    // Switch to weekly preset -> updates cron payload without showing raw cron input
    await act(async () => {
      if (presetSelect) {
        presetSelect.value = 'weekly';
        presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(container.querySelector('[data-testid="bp-backend-cron-input"]')).toBeNull();
    await act(async () => {
      saveScheduleBtn?.click();
    });
    expect(updateScheduleMock).toHaveBeenLastCalledWith({
      enabled: true,
      cron: '0 6 * * 0',
      timezone: 'UTC',
    });

    // Switch to custom schedule -> reveals raw cron input
    await act(async () => {
      if (presetSelect) {
        presetSelect.value = 'custom';
        presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    const cronInput = container.querySelector<HTMLInputElement>('[data-testid="bp-backend-cron-input"]');
    expect(cronInput).not.toBeNull();
    expect(cronInput?.value).toBe('0 6 * * 0');
    await act(async () => {
      if (cronInput) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(cronInput, '0 4 * * 1');
        cronInput.dispatchEvent(new Event('input', { bubbles: true }));
        cronInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    await act(async () => {
      saveScheduleBtn?.click();
    });
    expect(updateScheduleMock).toHaveBeenLastCalledWith({
      enabled: true,
      cron: '0 4 * * 1',
      timezone: 'UTC',
    });

    // 3. Sync deployment after npm update
    const syncBtn = container.querySelector<HTMLButtonElement>('[data-testid="bp-backend-sync-btn"]');
    expect(syncBtn?.textContent).toBe('Sync Workflow YAML');
    await act(async () => {
      syncBtn?.click();
    });
    expect(syncMock).toHaveBeenCalledWith({ preserveSchedule: true, dryRun: false });
    expect(container.querySelector('[data-testid="bp-backend-feedback"]')?.textContent).toContain('v0.142.0');
  });

  it('shows non-monitored static pipeline notice and hides live trigger/schedule controls for static backend', async () => {
    const client = makeBaseClient({
      getBackendHealth: vi.fn(async () => ({
        ...sampleHealth,
        backendId: 'static-pipeline',
        backendKind: 'static' as const,
        status: 'static_pipeline' as const,
        monitored: false,
        summary: 'Books render inline during static site build.',
        contentHashDrift: false,
        pluginVersionDrift: false,
      })),
      getBackendSetup: vi.fn(async () => ({
        ...sampleSetup,
        backendId: 'static-pipeline',
        backendKind: 'static' as const,
        ready: true,
        summary: 'Static pipeline configured.',
        checks: [],
      })),
      getBackendSchedule: vi.fn(async () => ({
        backendId: 'static-pipeline',
        backendKind: 'static' as const,
        schedule: {
          supported: false,
          enabled: false,
          cron: null,
          timezone: 'UTC',
          description: 'Inline with static publish',
          lastRunAt: null,
          nextRunAt: null,
          source: 'static',
        },
      })),
    });

    const container = await mount(
      <BookPublishingProvider client={client}>
        <BookPublishingBackendSection idPrefix="static" />
      </BookPublishingProvider>
    );

    expect(container.querySelector('[data-testid="bp-backend-health-status"]')?.textContent).toContain(
      'Static Pipeline'
    );
    expect(container.querySelector('[data-testid="bp-backend-static-notice"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="bp-backend-trigger-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="bp-backend-schedule-box"]')).toBeNull();
  });

  it('selects Custom schedule and reveals cron input when a non-preset cron expression is loaded', async () => {
    const client = makeBaseClient({
      getBackendHealth: vi.fn(async () => sampleHealth),
      getBackendSetup: vi.fn(async () => ({ ...sampleSetup, checks: [] })),
      getBackendSchedule: vi.fn(async () => ({
        ...sampleSchedule,
        schedule: {
          ...sampleSchedule.schedule,
          cron: '30 3 * * 2',
          description: 'Tuesdays at 03:30 UTC',
        },
      })),
    });

    const container = await mount(
      <BookPublishingProvider client={client}>
        <BookPublishingBackendSection idPrefix="custom" />
      </BookPublishingProvider>
    );

    const presetSelect = container.querySelector<HTMLSelectElement>(
      '[data-testid="bp-backend-schedule-preset"]'
    );
    expect(presetSelect?.value).toBe('custom');
    const cronInput = container.querySelector<HTMLInputElement>('[data-testid="bp-backend-cron-input"]');
    expect(cronInput).not.toBeNull();
    expect(cronInput?.value).toBe('30 3 * * 2');

    const details = container.querySelector<HTMLDetailsElement>(
      '[data-testid="bp-backend-schedule-tech-details"]'
    );
    expect(details?.open).toBe(false);
    const summary = details?.querySelector('summary');
    await act(async () => {
      summary?.click();
    });
    expect(details?.open).toBe(true);
    expect(details?.textContent).toContain('.github/workflows/kinloom-book-publish.yml');
  });

  it('handles static-fallback warning, skipped_unchanged neutral feedback, paused schedule description, and container sync label', async () => {
    // 1. Static fallback backend shows unconfigured warning instead of static-site reassurance
    const fallbackClient = makeBaseClient({
      getBackendHealth: vi.fn(async () => ({
        ...sampleHealth,
        backendId: 'kinloom-book-backend-static-fallback',
        backendKind: 'static' as const,
        status: 'unconfigured' as const,
        monitored: false,
        lastBuildAt: null,
        lastBuildStatus: 'idle' as const,
      })),
    });
    const fallbackEl = await mount(
      <BookPublishingProvider client={fallbackClient}>
        <BookPublishingBackendSection idPrefix="fallback" />
      </BookPublishingProvider>
    );
    expect(fallbackEl.querySelector('[data-testid="bp-backend-static-notice"]')?.textContent).toContain(
      'No automated publishing backend is configured on this server.'
    );
    expect(fallbackEl.textContent).toContain('Not Published Yet');
    expect(fallbackEl.textContent).toContain('Never run');

    // 2. Cloudflare container backend with paused schedule & skipped_unchanged trigger response
    const containerClient = makeBaseClient({
      getBackendHealth: vi.fn(async () => ({
        ...sampleHealth,
        backendId: 'kinloom-book-backend-cloudflare-container',
        backendKind: 'cloudflare-container' as const,
        lastBuildStatus: 'skipped_unchanged' as const,
      })),
      getBackendSchedule: vi.fn(async () => ({
        backendId: 'kinloom-book-backend-cloudflare-container',
        backendKind: 'cloudflare-container' as const,
        schedule: {
          ...sampleSchedule.schedule,
          enabled: false,
          cron: '0 6 * * *',
          description: 'Container schedule is paused.',
        },
      })),
      triggerBackendBuild: vi.fn(async () => ({
        accepted: false,
        status: 'skipped_unchanged' as const,
        runId: null,
        runUrl: null,
        message: 'Already up to date.',
        triggeredAt: '2026-12-09T12:00:00Z',
      })),
      syncBackendDeployment: vi.fn(async () => ({
        updated: true,
        targetVersion: '1.6.9',
        previousVersion: '1.6.8',
        targetResource: 'container',
        summary: 'Synced container.',
        syncedAt: '2026-12-09T12:00:00Z',
      })),
    });
    const containerEl = await mount(
      <BookPublishingProvider client={containerClient}>
        <BookPublishingBackendSection idPrefix="cf" />
      </BookPublishingProvider>
    );
    expect(containerEl.textContent).toContain('Skipped (up to date)');
    expect(containerEl.textContent).toContain('Container schedule is paused.');
    expect(containerEl.querySelector('[data-testid="bp-backend-sync-btn"]')?.textContent).toBe(
      'Sync Container Image'
    );
    await act(async () => {
      containerEl.querySelector<HTMLButtonElement>('[data-testid="bp-backend-trigger-btn"]')?.click();
    });
    const fb = containerEl.querySelector('[data-testid="bp-backend-feedback"]');
    expect(fb?.getAttribute('role')).toBe('status');
    expect(fb?.textContent).toContain('Editions are already up to date.');
  });

  it('covers degraded/unhealthy/unconfigured badges, error feedback paths, paused schedule save, and fail setup checks', async () => {
    const client = makeBaseClient({
      getBackendHealth: vi.fn(async () => ({
        ...sampleHealth,
        status: 'degraded' as const,
        lastBuildStatus: 'failed' as const,
        contentHashDrift: false,
        pluginVersionDrift: false,
        deployedPluginVersion: null,
      })),
      getBackendSetup: vi.fn(async () => ({
        ...sampleSetup,
        checks: [
          {
            id: 'c1',
            label: 'Fail check',
            status: 'fail' as const,
            detail: 'Missing secret',
            remediation: 'Add secret',
          },
        ],
      })),
      getBackendSchedule: vi.fn(async () => ({
        ...sampleSchedule,
        schedule: { ...sampleSchedule.schedule, enabled: true, cron: '0 6 * * *' },
      })),
      triggerBackendBuild: vi.fn(async () => {
        throw new Error('Dispatch failed');
      }),
      updateBackendSchedule: vi
        .fn()
        .mockRejectedValueOnce(new Error('Schedule save failed'))
        .mockResolvedValueOnce({
          ...sampleSchedule,
          schedule: { ...sampleSchedule.schedule, enabled: false },
        }),
      syncBackendDeployment: vi.fn(async () => {
        throw new Error('Sync failed');
      }),
    });

    const el = await mount(
      <BookPublishingProvider client={client}>
        <BookPublishingBackendSection idPrefix="errs" />
      </BookPublishingProvider>
    );
    expect(el.querySelector('[data-testid="bp-backend-health-status"]')?.textContent).toBe('Degraded');
    expect(el.textContent).toContain('Failed');
    expect(el.textContent).toContain('Not synced yet');
    expect(el.textContent).toContain('✕ Fail check:');

    // Toggle force rebuild checkbox + trigger failure
    const forceCb = el.querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(async () => {
      forceCb?.click();
    });
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-testid="bp-backend-trigger-btn"]')?.click();
    });
    expect(el.querySelector('[data-testid="bp-backend-feedback"]')?.getAttribute('role')).toBe('alert');
    expect(el.querySelector('[data-testid="bp-backend-feedback"]')?.textContent).toContain('Dispatch failed');

    // Save schedule failure then paused success
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-testid="bp-backend-schedule-save-btn"]')?.click();
    });
    expect(el.querySelector('[data-testid="bp-backend-feedback"]')?.textContent).toContain(
      'Schedule save failed'
    );
    await act(async () => {
      el.querySelector<HTMLInputElement>('[data-testid="bp-backend-schedule-enabled"]')?.click();
    });
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-testid="bp-backend-schedule-save-btn"]')?.click();
    });
    expect(el.querySelector('[data-testid="bp-backend-feedback"]')?.textContent).toContain('(paused)');

    // Sync failure
    await act(async () => {
      el.querySelector<HTMLButtonElement>('[data-testid="bp-backend-sync-btn"]')?.click();
    });
    expect(el.querySelector('[data-testid="bp-backend-feedback"]')?.textContent).toContain('Sync failed');

    // Refresh button
    const refreshBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Refresh Publishing Status')
    );
    await act(async () => {
      refreshBtn?.click();
    });

    // Unhealthy + queued/running status badges
    const unhealthyEl = await mount(
      <BookPublishingProvider
        client={makeBaseClient({
          getBackendHealth: vi.fn(async () => ({
            ...sampleHealth,
            status: 'unhealthy' as const,
            lastBuildStatus: 'running' as const,
          })),
        })}
      >
        <BookPublishingBackendSection idPrefix="unhealthy" />
      </BookPublishingProvider>
    );
    expect(unhealthyEl.querySelector('[data-testid="bp-backend-health-status"]')?.textContent).toBe(
      'Unhealthy'
    );
    expect(unhealthyEl.textContent).toContain('Running');

    const unconfiguredEl = await mount(
      <BookPublishingProvider
        client={makeBaseClient({
          getBackendHealth: vi.fn(async () => ({
            ...sampleHealth,
            status: 'unconfigured' as const,
            lastBuildStatus: 'queued' as const,
          })),
        })}
      >
        <BookPublishingBackendSection idPrefix="unconf" />
      </BookPublishingProvider>
    );
    expect(unconfiguredEl.querySelector('[data-testid="bp-backend-health-status"]')?.textContent).toBe(
      'Not Configured'
    );
    expect(unconfiguredEl.textContent).toContain('Queued');
  });
});

describe('PrebuiltBookEditionsSection status variants', () => {
  it('maps queued, failed, drifted edition status and separate epubTotalVolumes accurately', async () => {
    const baseManifest = {
      contentHash: 'sha256:aaa',
      engineVersion: '2.0.0',
      irSchemaVersion: '2.0.0',
      publishedAt: '2026-12-09T06:00:00.000Z',
      publishedBy: 'ci',
      backendKind: 'github-actions' as const,
      totalPeople: 10,
      totalVolumes: 1,
      epubTotalVolumes: 3,
      artifacts: [
        {
          artifactId: 'epub-1',
          format: 'epub' as const,
          kind: 'epub' as const,
          volumeNumber: 1,
          totalVolumes: 1,
          volumeTitle: 'Test',
          filename: 'book.epub',
          contentType: 'application/epub+zip',
          byteLength: 5000,
          sha256: 'sha256:bbb',
          r2Key: 'books/aaa/book.epub',
          downloadUrl: '/dl/epub-1',
        },
      ],
    };

    const runningEl = await mount(
      <PrebuiltBookEditionsSection
        prebuilt={{
          currentContentHash: 'sha256:bbb',
          publishedContentHash: 'sha256:aaa',
          isUpToDate: false,
          lastBuildAt: '2026-12-09T06:00:00.000Z',
          lastBuildStatus: 'running',
          manifest: baseManifest,
        }}
      />
    );
    expect(runningEl.querySelector('[data-testid="member-prebuilt-sync-status"]')?.textContent).toBe(
      'Update in Progress'
    );
    expect(runningEl.textContent).toContain('1 print volume · 3 EPUB volumes');

    const failedEl = await mount(
      <PrebuiltBookEditionsSection
        prebuilt={{
          currentContentHash: 'sha256:bbb',
          publishedContentHash: 'sha256:aaa',
          isUpToDate: false,
          lastBuildAt: '2026-12-09T06:00:00.000Z',
          lastBuildStatus: 'failed',
          manifest: baseManifest,
        }}
      />
    );
    expect(failedEl.querySelector('[data-testid="member-prebuilt-sync-status"]')?.textContent).toBe(
      'Last Update Failed'
    );

    const driftedEl = await mount(
      <PrebuiltBookEditionsSection
        prebuilt={{
          currentContentHash: 'sha256:bbb',
          publishedContentHash: 'sha256:aaa',
          isUpToDate: false,
          lastBuildAt: '2026-12-09T06:00:00.000Z',
          lastBuildStatus: 'idle',
          manifest: baseManifest,
        }}
      />
    );
    expect(driftedEl.querySelector('[data-testid="member-prebuilt-sync-status"]')?.textContent).toBe(
      'Archive Updated Since Last Edition'
    );
  });
});

describe('PrebuiltBookEditionsSection (Read-only member downloads)', () => {
  it('renders prebuilt Portrait PDF volumes and Kindle EPUB links with zero rebuild/generate buttons', async () => {
    const prebuilt: UiBookPrebuiltResponse = {
      currentContentHash: 'sha256:abcdef1234567890',
      publishedContentHash: 'sha256:abcdef1234567890',
      isUpToDate: true,
      lastBuildAt: '2026-12-09T06:00:00.000Z',
      lastBuildStatus: 'succeeded',
      manifest: {
        contentHash: 'sha256:abcdef1234567890',
        engineVersion: '2.0.0',
        irSchemaVersion: '2.0.0',
        publishedAt: '2026-12-09T06:00:00.000Z',
        publishedBy: 'github-actions',
        backendKind: 'github-actions',
        totalPeople: 62,
        totalVolumes: 2,
        artifacts: [
          {
            artifactId: 'portrait-v1-interior',
            format: 'portrait-pdf',
            kind: 'interior',
            volumeNumber: 1,
            totalVolumes: 2,
            volumeTitle: 'Volume I of II',
            filename: 'book-portrait-v1.pdf',
            contentType: 'application/pdf',
            byteLength: 4_200_000,
            pageCount: 184,
            sha256: 'sha256:1111',
            r2Key: 'books/abcdef/book-portrait-v1.pdf',
            downloadUrl: '/api/plugins/book-publishing/prebuilt/download/portrait-v1-interior',
          },
          {
            artifactId: 'portrait-v1-cover',
            format: 'portrait-pdf',
            kind: 'cover',
            volumeNumber: 1,
            totalVolumes: 2,
            volumeTitle: 'Volume I of II',
            filename: 'book-portrait-v1-cover.pdf',
            contentType: 'application/pdf',
            byteLength: 36_864,
            pageCount: 1,
            sha256: 'sha256:2222',
            r2Key: 'books/abcdef/book-portrait-v1-cover.pdf',
            downloadUrl: '/api/plugins/book-publishing/prebuilt/download/portrait-v1-cover',
          },
          {
            artifactId: 'epub-complete',
            format: 'epub',
            kind: 'epub',
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'Garland Family Chronicle',
            filename: 'book.epub',
            contentType: 'application/epub+zip',
            byteLength: 195_000,
            sha256: 'sha256:3333',
            r2Key: 'books/abcdef/book.epub',
            downloadUrl: '/api/plugins/book-publishing/prebuilt/download/epub-complete',
          },
        ],
      },
    };

    const container = await mount(<PrebuiltBookEditionsSection prebuilt={prebuilt} />);
    expect(container.querySelector('[data-testid="member-prebuilt-sync-status"]')?.textContent).toBe(
      'Up to Date'
    );
    // Plain-language invariant: no raw hex content hash or technical disclosures on public /books
    expect(container.textContent).not.toContain('abcdef123456');
    expect(container.querySelector('details')).toBeNull();
    expect(
      container
        .querySelector<HTMLAnchorElement>('[data-testid="member-prebuilt-download-portrait-v1-interior"]')
        ?.getAttribute('href')
    ).toBe('/api/plugins/book-publishing/prebuilt/download/portrait-v1-interior');
    expect(container.querySelector('[data-testid="member-prebuilt-download-epub-complete"]')).not.toBeNull();
    // Behavioral invariant: zero buttons that allow members to trigger builds or rebuilds
    expect(container.querySelectorAll('button').length).toBe(0);
  });

  it('shows a calm pending message with zero build triggers when no manifest is published yet', async () => {
    const container = await mount(
      <PrebuiltBookEditionsSection
        prebuilt={{
          currentContentHash: 'sha256:1234',
          publishedContentHash: null,
          isUpToDate: false,
          lastBuildAt: null,
          lastBuildStatus: 'idle',
          manifest: null,
        }}
      />
    );
    expect(container.querySelector('[data-testid="member-book-prebuilt-pending"]')).not.toBeNull();
    expect(container.querySelectorAll('button').length).toBe(0);
  });
});

describe('bookBackendModel parsers & formatters', () => {
  it('parses valid backend payloads and formats backend labels cleanly', () => {
    expect(formatBackendKindLabel('github-actions')).toBe('GitHub Actions');
    expect(formatBackendKindLabel('cloudflare-container')).toBe('Cloudflare Container');
    expect(formatBackendKindLabel('static')).toBe('Static Publish Pipeline');
    expect(formatShortHash('sha256:0123456789abcdef9999')).toBe('0123456789ab');
    expect(formatShortHash(null)).toBe('Never published');

    const health = parseUiBookBackendHealth(sampleHealth);
    expect(health.backendId).toBe('github-actions');
    const setup = parseUiBookBackendSetup(sampleSetup);
    expect(setup.checks).toHaveLength(2);
    const sched = parseUiBookBackendSchedule(sampleSchedule);
    expect(sched.schedule.cron).toBe('0 6 * * *');
    const trig = parseUiBookBackendTrigger({
      accepted: true,
      status: 'queued',
      runId: 'r1',
      runUrl: null,
      message: 'Queued',
      triggeredAt: '2026-12-09T00:00:00.000Z',
    });
    expect(trig.accepted).toBe(true);
    const sync = parseUiBookBackendSync({
      updated: true,
      targetVersion: '0.142.0',
      previousVersion: '0.141.0',
      targetResource: 'workflow.yml',
      summary: 'Synced',
      syncedAt: '2026-12-09T00:00:00.000Z',
    });
    expect(sync.updated).toBe(true);
    const prebuilt = parseUiBookPrebuiltResponse(
      {
        currentContentHash: 'sha256:aaa',
        publishedContentHash: 'sha256:aaa',
        isUpToDate: true,
        lastBuildAt: '2026-12-09T00:00:00.000Z',
        lastBuildStatus: 'succeeded',
        manifest: {
          contentHash: 'sha256:aaa',
          engineVersion: '2.0.0',
          irSchemaVersion: '2.0.0',
          publishedAt: '2026-12-09T00:00:00.000Z',
          publishedBy: 'ci',
          backendKind: 'github-actions',
          totalPeople: 10,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'epub-complete',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Test',
              filename: 'book.epub',
              contentType: 'application/epub+zip',
              byteLength: 5000,
              sha256: 'sha256:bbb',
              r2Key: 'books/aaa/book.epub',
            },
          ],
        },
      },
      (id) => `/dl/${id}`
    );
    expect(prebuilt.manifest?.artifacts[0]?.downloadUrl).toBe('/dl/epub-complete');
  });

  it('connects createHttpBookPublishingClient backend & prebuilt endpoints and renders read-only BookDownloadPage', async () => {
    const httpClient = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/prebuilt')) {
          return new Response(
            JSON.stringify({
              currentContentHash: 'sha256:abc',
              publishedContentHash: 'sha256:abc',
              isUpToDate: true,
              lastBuildAt: '2026-12-09T06:00:00.000Z',
              lastBuildStatus: 'succeeded',
              manifest: {
                contentHash: 'sha256:abc',
                engineVersion: '2.0.0',
                irSchemaVersion: '2.0.0',
                publishedAt: '2026-12-09T06:00:00.000Z',
                publishedBy: 'ci',
                backendKind: 'github-actions',
                totalPeople: 45,
                totalVolumes: 1,
                artifacts: [
                  {
                    artifactId: 'epub-complete',
                    format: 'epub',
                    kind: 'epub',
                    volumeNumber: 1,
                    totalVolumes: 1,
                    volumeTitle: 'Family Chronicle',
                    filename: 'book.epub',
                    contentType: 'application/epub+zip',
                    byteLength: 81920,
                    sha256: 'sha256:eee',
                    r2Key: 'books/abc/book.epub',
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('/backend/health')) {
          return new Response(JSON.stringify(sampleHealth), { status: 200 });
        }
        if (url.endsWith('/backend/setup')) {
          return new Response(JSON.stringify(sampleSetup), { status: 200 });
        }
        if (url.endsWith('/backend/schedule')) {
          return new Response(
            JSON.stringify(
              method === 'PUT'
                ? { ...sampleSchedule, schedule: { ...sampleSchedule.schedule, cron: '0 4 * * *' } }
                : sampleSchedule
            ),
            { status: 200 }
          );
        }
        if (url.endsWith('/backend/trigger')) {
          return new Response(
            JSON.stringify({
              accepted: true,
              status: 'queued',
              runId: 'r9',
              runUrl: null,
              message: 'Triggered',
              triggeredAt: '2026-12-09T07:00:00.000Z',
            }),
            { status: 202 }
          );
        }
        if (url.endsWith('/backend/sync')) {
          return new Response(
            JSON.stringify({
              updated: true,
              targetVersion: '0.142.0',
              previousVersion: '0.141.0',
              targetResource: 'workflow.yml',
              summary: 'Synced',
              syncedAt: '2026-12-09T07:00:00.000Z',
            }),
            { status: 200 }
          );
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
    });

    expect((await httpClient.getBackendHealth?.())?.status).toBe('healthy');
    expect((await httpClient.getBackendSetup?.())?.checks).toHaveLength(2);
    expect((await httpClient.getBackendSchedule?.())?.schedule.cron).toBe('0 6 * * *');
    expect(
      (await httpClient.updateBackendSchedule?.({ enabled: true, cron: '0 4 * * *' }))?.schedule.cron
    ).toBe('0 4 * * *');
    expect((await httpClient.triggerBackendBuild?.({ force: true }))?.accepted).toBe(true);
    expect((await httpClient.syncBackendDeployment?.())?.updated).toBe(true);

    const pageEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={httpClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(pageEl.querySelector('[data-testid="member-book-prebuilt-section"]')).not.toBeNull();
    expect(
      pageEl
        .querySelector<HTMLAnchorElement>('[data-testid="member-prebuilt-download-epub-complete"]')
        ?.getAttribute('href')
    ).toBe('https://archive.example/api/plugins/book-publishing/prebuilt/download/epub-complete');
    expect(pageEl.querySelectorAll('button').length).toBe(0);
  });

  it('handles queued build status, rejected trigger with accepted=false, non-Error throws, and custom cron schedule', async () => {
    const client = makeBaseClient({
      getBackendHealth: vi.fn(async () => ({
        ...sampleHealth,
        contentHashDrift: false,
        publishedContentHash: null,
        lastBuildStatus: 'queued' as const,
        lastBuildAt: null,
      })),
      getBackendSchedule: vi.fn(async () => ({
        ...sampleSchedule,
        schedule: {
          ...sampleSchedule.schedule,
          enabled: true,
          cron: '15 3 * * 1',
          description: 'Custom Monday schedule.',
        },
      })),
      triggerBackendBuild: vi
        .fn()
        .mockResolvedValueOnce({
          accepted: false,
          status: 'failed' as const,
          runId: null,
          runUrl: null,
          message: 'Rate limited by runner.',
          triggeredAt: '2026-12-09T12:00:00Z',
        })
        .mockRejectedValueOnce('raw-trigger-error'),
      updateBackendSchedule: vi.fn(async () => {
        throw 'raw-schedule-error';
      }),
      syncBackendDeployment: vi.fn(async () => {
        throw 'raw-sync-error';
      }),
    });

    const dom = await mount(
      <BookPublishingProvider client={client}>
        <BookPublishingBackendSection idPrefix="edge" />
      </BookPublishingProvider>
    );
    expect(dom.textContent).toContain('Last build: Queued');

    const triggerBtn = dom.querySelector<HTMLButtonElement>('[data-testid="bp-backend-trigger-btn"]');
    await act(async () => {
      triggerBtn?.click();
    });
    expect(dom.querySelector('[data-testid="bp-backend-feedback"]')?.textContent).toContain(
      'Rate limited by runner.'
    );

    await act(async () => {
      triggerBtn?.click();
    });
    expect(dom.querySelector('[data-testid="bp-backend-feedback"]')?.textContent).toContain(
      'Failed to trigger book build.'
    );

    await act(async () => {
      dom.querySelector<HTMLButtonElement>('[data-testid="bp-backend-schedule-save-btn"]')?.click();
    });
    expect(dom.querySelector('[data-testid="bp-backend-feedback"]')?.textContent).toContain(
      'Could not update publishing schedule.'
    );

    await act(async () => {
      dom.querySelector<HTMLButtonElement>('[data-testid="bp-backend-sync-btn"]')?.click();
    });
    expect(dom.querySelector('[data-testid="bp-backend-feedback"]')?.textContent).toContain(
      'Could not sync backend deployment.'
    );

    const idleDom = await mount(
      <BookPublishingProvider
        client={makeBaseClient({
          getBackendHealth: vi.fn(async () => ({
            ...sampleHealth,
            contentHashDrift: false,
            lastBuildStatus: 'idle' as const,
            lastBuildAt: null,
          })),
          getBackendSchedule: vi.fn(async () => ({
            ...sampleSchedule,
            schedule: {
              ...sampleSchedule.schedule,
              supported: false,
              enabled: false,
              cron: null,
              description: 'Schedule managed externally.',
            },
          })),
        })}
      >
        <BookPublishingBackendSection idPrefix="idle" />
      </BookPublishingProvider>
    );
    expect(idleDom.textContent).toContain('Not Published Yet');
    expect(idleDom.textContent).toContain('Schedule managed externally.');
  });
});
