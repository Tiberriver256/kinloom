import type { AdminDiagnosticsReport } from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KinloomPluginProvider } from '../../plugins/PluginContext.js';
import type { KinloomUiPlugin } from '../../plugins/types.js';
import { SystemDiagnosticsSection } from './SystemDiagnosticsSection.js';

let host: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  vi.useRealTimers();
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

function makeReport(): AdminDiagnosticsReport {
  return {
    generated_at: '2026-11-28T12:00:00Z',
    versions: {
      core_version: '0.88.0',
      server_version: '0.88.0',
      worker_version: '0.88.0',
      build_commit_sha: '5bfcf3c',
      build_timestamp: '2026-11-28T00:00:00Z',
      schema_migration_level: '0024_init',
    },
    runtime: {
      platform: 'cloudflare-workers',
      node_version: null,
      workers_compatibility_date: '2026-11-01',
      adapters: {
        repository: 'd1',
        bundle_cache: 'r2',
        media_store: 'r2',
        email_sender: 'resend',
        auth_provider_configured: true,
        auth_provider_id: 'google',
        pronunciation_generator: 'gemini',
        pronunciation_lexicon_store: 'd1',
      },
    },
    config: {
      mode: 'private',
      read_only_demo: false,
      auth_methods: {
        google_oauth: true,
        magic_link: true,
        invite_links: true,
        agent_tokens: true,
      },
      observability: {
        enabled: true,
        server_timing: true,
        security_telemetry: false,
        web_analytics: true,
      },
      wiki: {
        allow_talk: true,
        allow_watchlists: true,
        max_upload_bytes: 15 * 1024 * 1024,
      },
      privacy: {
        living_cutoff_years: 110,
        private_mode_shows_birth_year: true,
        strip_living_portraits: true,
        strip_living_residence_spans: true,
        mark_gedcom_living_confidential: true,
      },
    },
    archive: {
      head_revision_id: 42,
      bundle_cache_status: 'hit',
      counts: {
        people_deceased: 120,
        people_living: 15,
        events: 300,
        places: 45,
        sources: 80,
        media: 50,
        narratives: 12,
      },
    },
    health_checks: [
      { name: 'repository', status: 'pass', latency_ms: 4.2, detail: 'Head revision r42' },
      { name: 'bundle_cache', status: 'warn', latency_ms: 8.1, detail: 'Cache cold' },
      { name: 'media_store', status: 'fail', latency_ms: 12.0, detail: 'Unreachable' },
    ],
    plugins: [
      {
        id: 'test-ui',
        name: 'Test UI Plugin',
        version: '1.0.0',
        status: 'active',
        surface: 'server',
        route_count: 1,
        hooks: ['onRequestStart'],
        detail: 'OK',
      },
    ],
    recent_errors: [
      {
        timestamp: '2026-11-28T11:55:00Z',
        route: '/api/health',
        status: 500,
        error_code: 'INTERNAL',
      },
      {
        timestamp: '2026-11-28T11:55:00Z',
        route: '/api/health',
        status: 500,
        error_code: 'INTERNAL',
      },
    ],
  };
}

describe('SystemDiagnosticsSection behavioral branch coverage', () => {
  it('renders unsupported, error, loading, and full report states with copy success/failure and UI plugin hooks', async () => {
    vi.useFakeTimers();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    const samplePlugin: KinloomUiPlugin = {
      id: 'test-ui',
      name: 'Test UI Plugin',
      version: '1.0.0',
      provider: ({ children }) => <>{children}</>,
      slots: { indexWidgets: () => null },
      mediaRenderers: [{ kind: 'custom', render: () => null } as never],
      entityEditForms: { person: () => null } as never,
      entityCreateForms: { person: () => null } as never,
    };

    act(() => {
      root?.render(
        <KinloomPluginProvider plugins={[samplePlugin]}>
          <SystemDiagnosticsSection
            report={null}
            loading={false}
            error={null}
            supported={false}
            onRefresh={vi.fn()}
          />
        </KinloomPluginProvider>
      );
    });
    expect(host.textContent).toContain('System diagnostics are unavailable in this archive mode.');
    expect(host.textContent).not.toContain('active admin data source');
    expect(host.textContent).not.toContain('endpoint');

    act(() => {
      root?.render(
        <KinloomPluginProvider plugins={[samplePlugin]}>
          <SystemDiagnosticsSection
            report={null}
            loading={true}
            error="Load failed"
            supported={true}
            onRefresh={vi.fn()}
          />
        </KinloomPluginProvider>
      );
    });
    expect(host.textContent).toContain('Load failed');

    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const onRefresh = vi.fn().mockResolvedValue(undefined);
    act(() => {
      root?.render(
        <KinloomPluginProvider plugins={[samplePlugin]}>
          <SystemDiagnosticsSection
            report={makeReport()}
            loading={false}
            error={null}
            supported={true}
            onRefresh={onRefresh}
            maxIssueUrlLength={400}
          />
        </KinloomPluginProvider>
      );
    });

    expect(host.textContent).toContain('Select Copy Diagnostics for GitHub Issue first');
    expect(host.textContent).not.toContain('Click Copy Diagnostics for GitHub Issue');
    const statusPills = [...host.querySelectorAll('[class*="diag-status-pill"]')];
    expect(statusPills.map((pill) => pill.textContent)).toEqual([
      'Healthy',
      'Warning',
      'Unavailable',
      'Active',
      'Active',
    ]);
    expect(statusPills.every((pill) => pill.getAttribute('translate') === null)).toBe(true);
    expect(statusPills[0]?.className).toContain('is-pass');
    expect(statusPills[1]?.className).toContain('is-warn');
    expect(statusPills[2]?.className).toContain('is-fail');
    expect(statusPills[3]?.className).toContain('is-active');

    const copyBtn = [...host.querySelectorAll('button')].find((b) => /copy/i.test(b.textContent ?? ''));
    expect(copyBtn).toBeDefined();
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledTimes(3);
    act(() => {
      vi.advanceTimersByTime(2600);
    });

    const refreshBtn = [...host.querySelectorAll('button')].find((b) => /refresh/i.test(b.textContent ?? ''));
    await act(async () => {
      refreshBtn?.click();
    });
    expect(onRefresh).toHaveBeenCalled();
  });

  it('renders nullable provenance fallbacks, empty plugin/error lists, and missing clipboard API safely', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });

    const base = makeReport();
    const sparseReport: AdminDiagnosticsReport = {
      ...base,
      versions: {
        ...base.versions,
        worker_version: null,
        build_commit_sha: null,
        build_timestamp: null,
        schema_migration_level: null,
      },
      runtime: {
        ...base.runtime,
        node_version: 'v22.11.0',
        workers_compatibility_date: null,
        adapters: {
          ...base.runtime.adapters,
          auth_provider_configured: false,
          auth_provider_id: null,
        },
      },
      config: {
        ...base.config,
        read_only_demo: true,
        auth_methods: { ...base.config.auth_methods, google_oauth: false },
        observability: {
          enabled: false,
          server_timing: false,
          security_telemetry: true,
          web_analytics: false,
        },
      },
      health_checks: [{ name: 'repository', status: 'pass', latency_ms: -1, detail: null }],
      plugins: [],
      recent_errors: [],
    };

    act(() => {
      root?.render(
        <KinloomPluginProvider plugins={[]}>
          <SystemDiagnosticsSection
            report={sparseReport}
            loading={false}
            error={null}
            supported={true}
            onRefresh={async () => {}}
          />
        </KinloomPluginProvider>
      );
    });

    expect(host.textContent).toContain('not configured');
    expect(host.textContent).toContain('0.0\u00A0ms');
    expect(host.textContent).toContain('No server or UI plugins are currently registered.');
    expect(host.textContent).toContain('No server errors recorded in this runtime process.');

    const copyBtn = [...host.querySelectorAll('button')].find((b) => /copy/i.test(b.textContent ?? ''));
    await act(async () => {
      copyBtn?.click();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('Copy failed');
  });
});
