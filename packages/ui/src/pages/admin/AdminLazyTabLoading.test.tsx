/** @vitest-environment jsdom */
import type {
  AdminChangelogsResponse,
  AdminDataSource,
  AdminDiagnosticsReport,
  AdminDocsResponse,
  AdminSiteUpdatesResponse,
  ArchiveBundle,
  KinloomSiteConfig,
  PluginSettingsSnapshot,
  PluginSettingsUpdateRequest,
  SiteUpdateMutationResponse,
} from '@kinloom/core';
import { compileArchive, getBuiltinAdminDocs, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookPublishingClient } from '../../adapters/bookPublishingClient.js';
import type { ObservabilityStatsClient } from '../../adapters/observabilityStatsClient.js';
import type { OpenFinanceClient } from '../../adapters/openFinanceClient.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { PENDING_DYNAMIC_IMPORTS_KEY } from '../../lib/trackedImport.js';
import { createBookPublishingPlugin } from '../../plugins/bookPublishingPlugin.js';
import { createObservabilityStatsPlugin } from '../../plugins/observabilityStatsPlugin.js';
import { createOpenFinancePlugin } from '../../plugins/openFinancePlugin.js';
import { createWebMcpPlugin } from '../../plugins/webMcpPlugin.js';
import { AdminPage } from '../AdminPage.js';
import { AdminSettingsShell } from './AdminSettingsShell.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Lazy Admin Archive',
    familyName: 'Vance Family',
    gedcomSourceName: 'ADMIN_LAZY_TEST',
  },
});

const { bundle: testBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'private',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const sampleDiagnostics: AdminDiagnosticsReport = {
  generated_at: '2026-12-01T00:00:00.000Z',
  versions: {
    core_version: '0.99.1',
    server_version: '0.99.1',
    worker_version: '0.99.1',
    build_commit_sha: 'abc1234',
    build_timestamp: '2026-12-01T00:00:00Z',
    schema_migration_level: '0010.sql',
  },
  runtime: {
    platform: 'cloudflare-workers',
    node_version: null,
    workers_compatibility_date: '2026-08-06',
    adapters: {
      repository: 'd1',
      bundle_cache: 'r2',
      media_store: 'r2',
      email_sender: 'cloudflare-email',
      auth_provider_configured: true,
      auth_provider_id: 'google',
      pronunciation_generator: 'gemini-tts',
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
      security_telemetry: true,
      web_analytics: false,
    },
    wiki: {
      allow_talk: true,
      allow_watchlists: false,
      max_upload_bytes: 15_728_640,
    },
    privacy: {
      living_cutoff_years: 101,
      private_mode_shows_birth_year: true,
      strip_living_portraits: true,
      strip_living_residence_spans: true,
      mark_gedcom_living_confidential: true,
    },
  },
  archive: {
    head_revision_id: 1,
    bundle_cache_status: 'hit',
    counts: {
      people_deceased: 0,
      people_living: 0,
      events: 0,
      places: 0,
      sources: 0,
      media: 0,
      narratives: 0,
    },
  },
  health_checks: [{ name: 'repository', status: 'pass', latency_ms: 1.2, detail: 'Healthy' }],
  plugins: [],
  recent_errors: [],
};

const sampleChangelogs: AdminChangelogsResponse = {
  generated_at: '2026-12-01T00:00:00.000Z',
  modules: [
    {
      id: '@kinloom/core',
      name: 'Kinloom Core',
      kind: 'module',
      current_version: '0.99.1',
      entries: [
        {
          version: '0.99.1',
          date: '2026-12-01',
          summary: 'Release 0.99.1',
          changes: [{ category: 'added', text: 'Lazy tab loading.' }],
        },
      ],
    },
  ],
  plugins: [],
};

const sampleDocs: AdminDocsResponse = {
  generated_at: '2026-12-01T00:00:00.000Z',
  core_docs: [...getBuiltinAdminDocs()],
  plugin_docs: [],
};

const sampleUpdates: AdminSiteUpdatesResponse = {
  current_version: '0.99.1',
  deployment_mode: 'live_server',
  supports_live_apply: true,
  github_writeback_required: false,
  release_feed_origin: 'https://api.github.com',
  last_checked_at: '2026-12-01T00:00:00Z',
  available_release: {
    version: '0.99.2',
    tag: 'v0.99.2',
    published_at: '2026-12-01T00:00:00Z',
    bump_kind: 'patch',
    summary: 'Patch update',
    highlights: [],
    sha256: 'a1ba67a130459e662b49538193e8c2e2cdf4f19ec11af902db8fd658a4b1eed0',
    provenance_url: null,
    release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.2',
    requires_migrations: [],
    breaking_notes: null,
  },
  policy: {
    mode: 'patch_only',
    channel: 'stable',
    auto_backup_before_update: true,
    auto_rollback_on_health_failure: true,
    maintenance_window_utc: null,
    updated_at: null,
    updated_by: null,
  },
  preflight_checks: [],
  checkpoints: [
    {
      checkpoint_id: 'chk_1',
      created_at: '2026-11-30T00:00:00Z',
      created_by: 'admin@example.com',
      from_version: '0.99.0',
      target_version: '0.99.1',
      head_revision_id: 1,
      entity_count: 0,
      schema_migration_level: '0010.sql',
      backup_ref: 'r2://b',
      d1_bookmark: null,
      note: null,
    },
  ],
  recent_runs: [],
  pending_migrations: [],
};

const sampleUpdateMutation: SiteUpdateMutationResponse = {
  run: {
    run_id: 'run_1',
    kind: 'apply',
    status: 'succeeded',
    from_version: '0.99.1',
    to_version: '0.99.2',
    triggered_by: 'admin@example.com',
    trigger_source: 'admin_panel',
    started_at: '2026-12-01T00:00:00Z',
    completed_at: '2026-12-01T00:00:01Z',
    checkpoint_id: 'chk_1',
    error_message: null,
    steps: [],
  },
  status: sampleUpdates,
};

function createTrackedHarness() {
  let pluginEnabled = false;
  const buildPluginSnapshot = (enabled: boolean): PluginSettingsSnapshot => ({
    plugin_id: 'kinloom-sample-plugin',
    plugin_name: 'Sample Extension',
    plugin_version: '1.0.0',
    status: 'active',
    schema: {
      title: 'Sample Extension',
      sections: [
        {
          id: 'general',
          title: 'General',
          fields: [
            {
              key: 'enabled_flag',
              label: 'Enable sample flag',
              type: 'boolean',
              defaultValue: false,
            },
          ],
        },
      ],
    },
    values: { enabled_flag: enabled },
    secrets: {},
    readonly_values: {},
    updated_at: '2026-12-01T00:00:00.000Z',
    updated_by: 'admin@example.com',
  });

  const listUsers = vi.fn(async () => []);
  const listInvites = vi.fn(async () => []);
  const listAgentTokens = vi.fn(async () => []);
  const getSiteUpdates = vi.fn(async () => sampleUpdates);
  const getPluginSettings = vi.fn(async () => [buildPluginSnapshot(pluginEnabled)]);
  const updatePluginSettings = vi.fn(async (_pluginId: string, input: PluginSettingsUpdateRequest) => {
    pluginEnabled = Boolean(input.values?.['enabled_flag']);
    return buildPluginSnapshot(pluginEnabled);
  });
  const getSystemDiagnostics = vi.fn(async () => sampleDiagnostics);
  const getChangelogs = vi.fn(async () => sampleChangelogs);
  const getAdminDocs = vi.fn(async () => sampleDocs);
  const applySiteUpdate = vi.fn(async () => sampleUpdateMutation);
  const rollbackSiteUpdate = vi.fn(async () => sampleUpdateMutation);

  const adminClient: AdminDataSource = {
    listUsers,
    updateUserRole: vi.fn(async () => {
      throw new Error('unused');
    }),
    listInvites,
    createInvite: vi.fn(async () => {
      throw new Error('unused');
    }),
    revokeInvite: vi.fn(async () => {}),
    listAgentTokens,
    createAgentToken: vi.fn(async () => {
      throw new Error('unused');
    }),
    revokeAgentToken: vi.fn(async () => {}),
    getSiteUpdates,
    checkSiteUpdates: vi.fn(async () => sampleUpdates),
    updateSiteUpdatePolicy: vi.fn(async () => sampleUpdates),
    applySiteUpdate,
    rollbackSiteUpdate,
    getPluginSettings,
    updatePluginSettings,
    getSystemDiagnostics,
    getChangelogs,
    getAdminDocs,
  };

  const getBookStatus = vi.fn(async () => null);
  const bookClient: BookPublishingClient = {
    getStatus: getBookStatus,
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
  };

  const getObservabilityAdminStats = vi.fn(async () => null);
  const obsClient: ObservabilityStatsClient = {
    getAdminStats: getObservabilityAdminStats,
    setPublicBadgesEnabled: vi.fn(async (enabled: boolean) => enabled),
    getPublicConfig: vi.fn(async () => ({
      enabled: true,
      public_badges_enabled: false,
      record_spa_beacons: false,
    })),
    getPublicPageVisitCount: vi.fn(async () => null),
  };

  const getOpenFinanceAdminConfig = vi.fn(async () => null);
  const financeClient: OpenFinanceClient = {
    getPublicSummary: vi.fn(async () => null),
    getAdminConfig: getOpenFinanceAdminConfig,
    saveAdminConfig: vi.fn(async () => {
      throw new Error('unused');
    }),
  };

  const plugins = [
    createBookPublishingPlugin({ client: bookClient }),
    createObservabilityStatsPlugin({ client: obsClient, showPublicVisitBadges: false }),
    createOpenFinancePlugin({ client: financeClient, liveSync: false }),
    createWebMcpPlugin(),
  ];

  const getCounts = () => ({
    listUsers: listUsers.mock.calls.length,
    listInvites: listInvites.mock.calls.length,
    listAgentTokens: listAgentTokens.mock.calls.length,
    getSiteUpdates: getSiteUpdates.mock.calls.length,
    getPluginSettings: getPluginSettings.mock.calls.length,
    getSystemDiagnostics: getSystemDiagnostics.mock.calls.length,
    getChangelogs: getChangelogs.mock.calls.length,
    getAdminDocs: getAdminDocs.mock.calls.length,
    getBookStatus: getBookStatus.mock.calls.length,
    getObservabilityAdminStats: getObservabilityAdminStats.mock.calls.length,
    getOpenFinanceAdminConfig: getOpenFinanceAdminConfig.mock.calls.length,
  });

  const getTotalRequests = (): number => Object.values(getCounts()).reduce((sum, n) => sum + n, 0);

  return { adminClient, plugins, getCounts, getTotalRequests };
}

const cleanups: Array<() => void> = [];

async function mountAdminRoute(initialEntry: string, harness: ReturnType<typeof createTrackedHarness>) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={testBundle}
          plugins={harness.plugins}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'admin@example.com',
            displayName: 'Site Admin',
            role: 'admin',
          }}
          capabilities={{ canEdit: true, canManageSite: true, canUploadMedia: true }}
        >
          <AdminPage adminClient={harness.adminClient} />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushMicrotasks();
  });
  await act(async () => {
    await flushMicrotasks();
  });

  return container;
}

async function flushMicrotasks(): Promise<void> {
  const host = globalThis as typeof globalThis & {
    [PENDING_DYNAMIC_IMPORTS_KEY]?: Set<Promise<unknown>>;
  };
  for (let i = 0; i < 8; i += 1) {
    const pending = host[PENDING_DYNAMIC_IMPORTS_KEY];
    if (pending && pending.size > 0) {
      await Promise.allSettled([...pending]);
    }
    await Promise.resolve();
  }
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe('AdminPage lazy tab activation & plugin slot mounting regression', () => {
  it('fires exactly 3 access requests on default /admin mount and zero hidden-tab or plugin-slot requests', async () => {
    const harness = createTrackedHarness();
    await mountAdminRoute('/admin', harness);

    expect(harness.getTotalRequests()).toBe(3);
    expect(harness.getCounts()).toEqual({
      listUsers: 1,
      listInvites: 1,
      listAgentTokens: 1,
      getSiteUpdates: 0,
      getPluginSettings: 0,
      getSystemDiagnostics: 0,
      getChangelogs: 0,
      getAdminDocs: 0,
      getBookStatus: 0,
      getObservabilityAdminStats: 0,
      getOpenFinanceAdminConfig: 0,
    });
  });

  it('fires only the active tab requests when deep-linking directly to updates, plugins, hash, or system', async () => {
    const updatesHarness = createTrackedHarness();
    await mountAdminRoute('/admin?tab=updates', updatesHarness);
    expect(updatesHarness.getTotalRequests()).toBe(1);
    expect(updatesHarness.getCounts()).toEqual({
      listUsers: 0,
      listInvites: 0,
      listAgentTokens: 0,
      getSiteUpdates: 1,
      getPluginSettings: 0,
      getSystemDiagnostics: 0,
      getChangelogs: 0,
      getAdminDocs: 0,
      getBookStatus: 0,
      getObservabilityAdminStats: 0,
      getOpenFinanceAdminConfig: 0,
    });

    for (const pluginsEntry of ['/admin?tab=plugins', '/admin#plugin-settings']) {
      const pluginsHarness = createTrackedHarness();
      await mountAdminRoute(pluginsEntry, pluginsHarness);
      expect(pluginsHarness.getTotalRequests()).toBe(4);
      expect(pluginsHarness.getCounts()).toEqual({
        listUsers: 0,
        listInvites: 0,
        listAgentTokens: 0,
        getSiteUpdates: 0,
        getPluginSettings: 1,
        getSystemDiagnostics: 0,
        getChangelogs: 0,
        getAdminDocs: 0,
        getBookStatus: 1,
        getObservabilityAdminStats: 1,
        getOpenFinanceAdminConfig: 1,
      });
    }

    const systemHarness = createTrackedHarness();
    await mountAdminRoute('/admin?tab=system', systemHarness);
    expect(systemHarness.getTotalRequests()).toBe(3);
    expect(systemHarness.getCounts()).toEqual({
      listUsers: 0,
      listInvites: 0,
      listAgentTokens: 0,
      getSiteUpdates: 0,
      getPluginSettings: 0,
      getSystemDiagnostics: 1,
      getChangelogs: 1,
      getAdminDocs: 1,
      getBookStatus: 0,
      getObservabilityAdminStats: 0,
      getOpenFinanceAdminConfig: 0,
    });
  });

  it('reuses cached core tab data across tab switches and defers stale system refetches until system is visited', async () => {
    const harness = createTrackedHarness();
    const container = await mountAdminRoute('/admin', harness);

    const clickTab = async (id: string) => {
      await act(async () => {
        container.querySelector<HTMLButtonElement>(`#admin-tab-${id}`)?.click();
        await flushMicrotasks();
      });
    };

    // Visit updates and system once
    await clickTab('updates');
    await clickTab('system');
    expect(harness.getCounts()).toMatchObject({
      listUsers: 1,
      listInvites: 1,
      listAgentTokens: 1,
      getSiteUpdates: 1,
      getSystemDiagnostics: 1,
      getChangelogs: 1,
      getAdminDocs: 1,
      getPluginSettings: 0,
    });

    // Switching back and forth across already-loaded core tabs fires zero duplicate fetches
    await clickTab('access');
    await clickTab('updates');
    await clickTab('system');
    expect(harness.getCounts()).toMatchObject({
      listUsers: 1,
      listInvites: 1,
      listAgentTokens: 1,
      getSiteUpdates: 1,
      getSystemDiagnostics: 1,
      getChangelogs: 1,
      getAdminDocs: 1,
    });

    // Switch to plugins and save a plugin setting -> diagnostics & changelogs stay deferred
    await clickTab('plugins');
    expect(harness.getCounts()).toMatchObject({
      getPluginSettings: 1,
      getBookStatus: 1,
      getObservabilityAdminStats: 1,
      getOpenFinanceAdminConfig: 1,
      getSystemDiagnostics: 1,
      getChangelogs: 1,
    });

    const checkbox = container.querySelector<HTMLInputElement>(
      '[data-testid="plugin-settings-card-kinloom-sample-plugin"] input[type="checkbox"]'
    );
    expect(checkbox).not.toBeNull();
    await act(async () => {
      checkbox?.click();
    });
    const saveBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-settings-card-kinloom-sample-plugin"] button[type="submit"]'
    );
    expect(saveBtn).not.toBeNull();
    await act(async () => {
      saveBtn?.click();
      await flushMicrotasks();
    });

    // Still on plugins tab: zero background calls to diagnostics or changelogs
    expect(harness.getCounts()).toMatchObject({
      getSystemDiagnostics: 1,
      getChangelogs: 1,
      getAdminDocs: 1,
    });

    // Visiting system tab reloads stale diagnostics & changelogs, without refetching docs
    await clickTab('system');
    expect(harness.getCounts()).toMatchObject({
      getSystemDiagnostics: 2,
      getChangelogs: 2,
      getAdminDocs: 1,
    });

    // Revisiting plugins keeps the plugin slot mounted with zero duplicate plugin fetches
    await clickTab('plugins');
    expect(harness.getCounts()).toMatchObject({
      getPluginSettings: 1,
      getBookStatus: 1,
      getObservabilityAdminStats: 1,
      getOpenFinanceAdminConfig: 1,
    });

    // Apply and rollback site updates on updates tab -> diagnostics stays deferred until system visit
    await clickTab('updates');
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('#admin-panel-updates button')]
        .find((b) => b.textContent === 'Update to v0.99.2')
        ?.click();
      await flushMicrotasks();
    });
    expect(harness.getCounts().getSystemDiagnostics).toBe(2);

    await clickTab('system');
    expect(harness.getCounts()).toMatchObject({
      getSystemDiagnostics: 3,
      getChangelogs: 2,
      getAdminDocs: 1,
    });

    await clickTab('updates');
    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('#admin-panel-updates button')]
        .find((b) => b.textContent === 'Restore v0.99.0')
        ?.click();
    });
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('#admin-panel-updates button')]
        .find((b) => b.textContent === 'Confirm Restore v0.99.0')
        ?.click();
      await flushMicrotasks();
    });
    expect(harness.getCounts().getSystemDiagnostics).toBe(3);

    await clickTab('system');
    expect(harness.getCounts().getSystemDiagnostics).toBe(4);

    // Manual refresh still works on demand
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('#admin-panel-system button')]
        .find((b) => b.textContent?.includes('Refresh Diagnostics'))
        ?.click();
      await flushMicrotasks();
    });
    expect(harness.getCounts().getSystemDiagnostics).toBe(5);
  });

  it('keeps AdminSettingsShell standalone mode mounting PluginSlot when activeTab is undefined', async () => {
    const harness = createTrackedHarness();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={testBundle}
            plugins={harness.plugins}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'admin@example.com',
              displayName: 'Site Admin',
              role: 'admin',
            }}
            capabilities={{ canEdit: true, canManageSite: true, canUploadMedia: true }}
          >
            <AdminSettingsShell
              diagnostics={null}
              diagnosticsLoading={false}
              diagnosticsError={null}
              diagnosticsSupported={false}
              onRefreshDiagnostics={async () => {}}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await flushMicrotasks();
    });

    expect(harness.getCounts()).toMatchObject({
      getBookStatus: 1,
      getObservabilityAdminStats: 1,
      getOpenFinanceAdminConfig: 1,
    });
  });
});
