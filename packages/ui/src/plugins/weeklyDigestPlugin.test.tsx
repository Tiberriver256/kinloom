// @vitest-environment jsdom

import type { ArchiveCapabilities, ArchiveDataSource, ArchiveSessionState } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  WeeklyDigestClient,
  WeeklyDigestRunSummary,
  WeeklyDigestSubscriptionState,
} from '../adapters/weeklyDigestClient.js';
import { TopBarAccountMenu } from '../components/topBar/TopBarAccountMenu.js';
import { ArchiveDataProvider } from '../context/ArchiveDataContext.js';
import { AdminSettingsShell } from '../pages/admin/AdminSettingsShell.js';
import { KinloomPluginProvider, PluginSlot } from './PluginContext.js';
import { createWeeklyDigestPlugin, WEEKLY_DIGEST_UI_PLUGIN_ID } from './weeklyDigestPlugin.js';

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Lincoln & Todd Historical Archive',
    familyName: 'Lincoln & Todd Family',
    gedcomSourceName: 'WEEKLY_DIGEST_UI_TEST',
  },
});

const ADMIN_SESSION: ArchiveSessionState = {
  authenticated: true,
  principal_kind: 'user',
  email: 'admin@archive.example.org',
  displayName: 'Sidney Jones',
  role: 'admin',
};

const MEMBER_SESSION: ArchiveSessionState = {
  authenticated: true,
  principal_kind: 'user',
  email: 'member@archive.example.org',
  displayName: 'Alex Garcia',
  role: 'viewer',
};

const ADMIN_CAPS: ArchiveCapabilities = {
  canEdit: true,
  canUploadMedia: true,
  canManageSite: true,
  hasRevisionHistory: true,
  hasTalk: false,
};

const MEMBER_CAPS: ArchiveCapabilities = {
  canEdit: false,
  canUploadMedia: false,
  canManageSite: false,
  hasRevisionHistory: false,
  hasTalk: false,
};

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makeDataSource(session: ArchiveSessionState, capabilities: ArchiveCapabilities): ArchiveDataSource {
  return {
    loadArchive: async () => ({
      bundle: {
        meta: {
          build_mode: 'private',
          generated_at: '2026-12-07T00:00:00.000Z',
          counts: {
            people: 0,
            living_redacted: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 0,
            media: 0,
            narratives: 0,
          },
        },
        people: [],
        places: [],
        events: [],
        media: [],
        narratives: [],
        sources: [],
        families: [],
        relationships: [],
        featured_people: [],
        residence_spans: [],
        place_ancestors: {},
        kinship: [],
      },
      etag: null,
      notModified: false,
    }),
    loadReadings: async () => null,
    getSession: async () => ({ session, capabilities }),
  };
}

function makeFakeClient(overrides: Partial<WeeklyDigestClient> = {}): WeeklyDigestClient {
  let subState: WeeklyDigestSubscriptionState = {
    enabled: true,
    email: 'member@archive.example.org',
    subscribed: false,
    suppressed: false,
    suppression_reason: null,
  };
  const runs: WeeklyDigestRunSummary[] = [
    {
      run_id: 'run_sched_1',
      week_key: '2026-W50',
      trigger_kind: 'scheduled',
      triggered_by: 'cron',
      window_start: '2026-12-01T00:00:00.000Z',
      window_end: '2026-12-07T00:00:00.000Z',
      status: 'sent',
      batch_count: 3,
      recipient_count: 14,
      sent_count: 14,
      failed_count: 0,
      subject: 'Weekly Family Updates — 3 new stories & 5 photos',
      error_summary: null,
      started_at: '2026-12-07T14:00:00.000Z',
      completed_at: '2026-12-07T14:00:05.000Z',
    },
  ];
  return {
    getPreview: vi.fn(async () => ({
      subject: 'Weekly Family Updates — 3 new stories & 5 photos',
      html: '<html lang="en"><body><p>Letters from the Eighth Street Parlor</p></body></html>',
      text: 'Letters from the Eighth Street Parlor\nhttps://archive.example.org',
      html_bytes: 28 * 1024,
      trimmed_count: 0,
    })),
    getDiagnostics: vi.fn(async () => ({
      enabled: true,
      delivery_provider: 'resend' as const,
      subscriber_count: 14,
      cron_status: 'active' as const,
      warnings: [],
    })),
    getRuns: vi.fn(async () => runs),
    sendTest: vi.fn(async () => ({ ok: true, to: 'admin@archive.example.org', messageId: 'msg_test_1' })),
    sendNow: vi.fn(async () => ({
      run_id: 'run_manual_1',
      status: 'sent',
      sent_count: 14,
      failed_count: 0,
      recipient_count: 14,
    })),
    getSubscription: vi.fn(async () => subState),
    setSubscription: vi.fn(async ({ subscribed }) => {
      subState = { ...subState, subscribed };
      return subState;
    }),
    ...overrides,
  };
}

function mount(node: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

afterEach(() => {
  window.sessionStorage.clear();
});

describe('createWeeklyDigestPlugin UI integration', () => {
  it('returns an inert disabled plugin with zero provider, zero slots, and zero network requests when enabled=false', () => {
    const client = makeFakeClient();
    const plugin = createWeeklyDigestPlugin({ enabled: false, client });
    expect(plugin.id).toBe(WEEKLY_DIGEST_UI_PLUGIN_ID);
    expect(plugin.status).toBe('disabled');
    expect(plugin.provider).toBeUndefined();
    expect(plugin.slots).toBeUndefined();
    expect(client.getPreview).not.toHaveBeenCalled();
    expect(client.getSubscription).not.toHaveBeenCalled();
  });

  it('mounts WeeklyDigestPanel in AdminSettingsShell for admins, shows recent runs, and requires force-send confirmation', async () => {
    const client = makeFakeClient();
    const plugin = createWeeklyDigestPlugin({ client });

    const { container, unmount } = mount(
      <MemoryRouter>
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={makeDataSource(ADMIN_SESSION, ADMIN_CAPS)}
          initialAuthState={{ session: ADMIN_SESSION, capabilities: ADMIN_CAPS }}
        >
          <KinloomPluginProvider plugins={[plugin]}>
            <AdminSettingsShell
              activeTab="plugins"
              diagnostics={null}
              diagnosticsLoading={false}
              diagnosticsError={null}
              diagnosticsSupported={false}
              onRefreshDiagnostics={async () => {}}
            />
          </KinloomPluginProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="weekly-digest-panel"]')).not.toBeNull();
      expect(container.textContent).toContain('Weekly Family Updates — 3 new stories & 5 photos');
    });

    expect(container.textContent).toContain('14 subscribers');
    expect(container.textContent).toContain('Recent Delivery Runs');
    expect(container.textContent).toContain('Sent · 14 delivered');

    // Force send requires explicit confirmation step
    const forceOpenBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Force Re-send This Week'
    );
    expect(forceOpenBtn).toBeTruthy();
    await act(async () => {
      forceOpenBtn?.click();
    });
    expect(client.sendNow).not.toHaveBeenCalled();

    const confirmForceBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Confirm Force Send'
    );
    expect(confirmForceBtn).toBeTruthy();
    await act(async () => {
      confirmForceBtn?.click();
    });
    expect(client.sendNow).toHaveBeenCalledWith({ force: true, confirmForce: true });

    unmount();
  });

  it('gates WeeklyDigestPanel behind canManageSite so non-admins never see it', async () => {
    const client = makeFakeClient();
    const plugin = createWeeklyDigestPlugin({ client });

    const { container, unmount } = mount(
      <MemoryRouter>
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={makeDataSource(MEMBER_SESSION, MEMBER_CAPS)}
          initialAuthState={{ session: MEMBER_SESSION, capabilities: MEMBER_CAPS }}
        >
          <KinloomPluginProvider plugins={[plugin]}>
            <AdminSettingsShell
              activeTab="plugins"
              diagnostics={null}
              diagnosticsLoading={false}
              diagnosticsError={null}
              diagnosticsSupported={false}
              onRefreshDiagnostics={async () => {}}
            />
          </KinloomPluginProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="weekly-digest-panel"]')).toBeNull();
    expect(client.getPreview).not.toHaveBeenCalled();
    expect(client.getRuns).not.toHaveBeenCalled();
    unmount();
  });

  it('renders dismissible opt-in banner in indexWidgets and keeps Weekly Family Updates switch available in TopBarAccountMenu', async () => {
    const client = makeFakeClient();
    const plugin = createWeeklyDigestPlugin({ client });
    const menuRef = createRef<HTMLElement>();

    const { container, unmount } = mount(
      <MemoryRouter>
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={makeDataSource(MEMBER_SESSION, MEMBER_CAPS)}
          initialAuthState={{ session: MEMBER_SESSION, capabilities: MEMBER_CAPS }}
        >
          <KinloomPluginProvider plugins={[plugin]}>
            <PluginSlot name="indexWidgets" />
            <TopBarAccountMenu
              disclosureMenuId="account-menu-test"
              accountDropdownRef={menuRef}
              pathname="/"
              isSignedInMember
              isInviteViewer={false}
              showInviteSignIn={false}
              canShowTopBarShare={false}
              isShareableSubpage={false}
              memberLabel="Alex Garcia"
              session={MEMBER_SESSION}
              capabilities={MEMBER_CAPS}
              hasLogout={false}
              signingOut={false}
              hasOnboarding={false}
              navPluginRoutes={[]}
              preference="system"
              systemTheme="light"
              setPreference={() => {}}
              onCloseAccount={() => {}}
              onOpenShareModal={() => {}}
              onTopBarShare={() => {}}
              onOpenSignIn={() => {}}
              onOpenSources={() => {}}
              onOpenGuide={() => {}}
              onOpenChecklist={() => {}}
              onOpenShortcuts={() => {}}
              onResetOnboarding={() => {}}
              onLogout={() => {}}
            />
          </KinloomPluginProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="weekly-digest-opt-in-banner"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="account-menu-weekly-digest-switch"]')).not.toBeNull();
    });

    // Subscribe via banner -> Account Menu switch reflects aria-checked="true"
    const subscribeBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-testid="weekly-digest-opt-in-banner"] button')
    ).find((b) => b.textContent === 'Subscribe to Weekly Updates');
    await act(async () => {
      subscribeBtn?.click();
    });
    expect(client.setSubscription).toHaveBeenCalledWith({
      subscribed: true,
      consentSource: 'self_opt_in',
    });

    const menuSwitch = container.querySelector<HTMLButtonElement>(
      '[data-testid="account-menu-weekly-digest-switch"]'
    );
    expect(menuSwitch?.getAttribute('aria-checked')).toBe('true');

    // Dismiss banner -> banner disappears, Account Menu switch stays available and toggles back off
    const dismissBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss weekly updates banner"]'
    );
    await act(async () => {
      dismissBtn?.click();
    });
    expect(container.querySelector('[data-testid="weekly-digest-opt-in-banner"]')).toBeNull();
    expect(container.querySelector('[data-testid="account-menu-weekly-digest-switch"]')).not.toBeNull();

    await act(async () => {
      menuSwitch?.click();
    });
    expect(client.setSubscription).toHaveBeenLastCalledWith({
      subscribed: false,
      consentSource: 'self_opt_in',
    });
    expect(menuSwitch?.getAttribute('aria-checked')).toBe('false');

    unmount();
  });

  it('renders zero member UI when server plugin reports enabled=false', async () => {
    const client = makeFakeClient({
      getSubscription: vi.fn(async () => ({
        enabled: false,
        email: 'member@archive.example.org',
        subscribed: false,
        suppressed: false,
        suppression_reason: null,
      })),
    });
    const plugin = createWeeklyDigestPlugin({ client });
    const menuRef = createRef<HTMLElement>();

    const { container, unmount } = mount(
      <MemoryRouter>
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          dataSource={makeDataSource(MEMBER_SESSION, MEMBER_CAPS)}
          initialAuthState={{ session: MEMBER_SESSION, capabilities: MEMBER_CAPS }}
        >
          <KinloomPluginProvider plugins={[plugin]}>
            <PluginSlot name="indexWidgets" />
            <TopBarAccountMenu
              disclosureMenuId="account-menu-disabled"
              accountDropdownRef={menuRef}
              pathname="/"
              isSignedInMember
              isInviteViewer={false}
              showInviteSignIn={false}
              canShowTopBarShare={false}
              isShareableSubpage={false}
              memberLabel="Alex Garcia"
              session={MEMBER_SESSION}
              capabilities={MEMBER_CAPS}
              hasLogout={false}
              signingOut={false}
              hasOnboarding={false}
              navPluginRoutes={[]}
              preference="system"
              systemTheme="light"
              setPreference={() => {}}
              onCloseAccount={() => {}}
              onOpenShareModal={() => {}}
              onTopBarShare={() => {}}
              onOpenSignIn={() => {}}
              onOpenSources={() => {}}
              onOpenGuide={() => {}}
              onOpenChecklist={() => {}}
              onOpenShortcuts={() => {}}
              onResetOnboarding={() => {}}
              onLogout={() => {}}
            />
          </KinloomPluginProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );

    await vi.waitFor(() => {
      expect(client.getSubscription).toHaveBeenCalledTimes(1);
    });

    expect(container.querySelector('[data-testid="weekly-digest-opt-in-banner"]')).toBeNull();
    expect(container.querySelector('[data-testid="account-menu-weekly-digest"]')).toBeNull();
    unmount();
  });
});
