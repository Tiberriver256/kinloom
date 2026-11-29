/** @vitest-environment jsdom */
import type { AdminDataSource, ArchiveBundle, ArchiveDataSource, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { KinloomPluginProvider } from '../../plugins/PluginContext.js';
import { AdminPage } from '../AdminPage.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Admin Archive',
    familyName: 'Vance Family',
    gedcomSourceName: 'ADMIN_NAV_TEST',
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

const cleanups: Array<() => void> = [];

function mountAdmin(initialEntry: string, adminClient: AdminDataSource): HTMLDivElement {
  const plainDataSource: ArchiveDataSource = {
    loadArchive: async () => ({ bundle: testBundle, etag: '"r1"', notModified: false }),
    loadReadings: async () => null,
    admin: adminClient,
  };
  const c = document.createElement('div');
  document.body.append(c);
  const root = createRoot(c);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={testBundle}
          dataSource={plainDataSource}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'admin@example.com',
            displayName: 'Site Admin',
            role: 'admin',
          }}
          capabilities={{ canEdit: true, canManageSite: true, canUploadMedia: true }}
        >
          <KinloomPluginProvider plugins={[]}>
            <AdminPage adminClient={adminClient} />
          </KinloomPluginProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    c.remove();
  });
  return c;
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe('AdminPage structured tab navigation (#128)', () => {
  const adminClient: AdminDataSource = {
    listUsers: async () => [],
    updateUserRole: async () => {
      throw new Error('unused');
    },
    listInvites: async () => [],
    createInvite: async () => {
      throw new Error('unused');
    },
    revokeInvite: async () => {},
    listAgentTokens: async () => [],
    createAgentToken: async () => {
      throw new Error('unused');
    },
    revokeAgentToken: async () => {},
  };

  it('defaults to People & Access, switches panels via click and keyboard arrows, and respects ?tab and #hash deep links', async () => {
    const c = mountAdmin('/admin', adminClient);
    await act(async () => {
      await Promise.resolve();
    });

    const accessTab = c.querySelector<HTMLButtonElement>('#admin-tab-access');
    const updatesTab = c.querySelector<HTMLButtonElement>('#admin-tab-updates');
    const pluginsTab = c.querySelector<HTMLButtonElement>('#admin-tab-plugins');
    const systemTab = c.querySelector<HTMLButtonElement>('#admin-tab-system');
    expect(accessTab).not.toBeNull();
    expect(updatesTab).not.toBeNull();
    expect(pluginsTab).not.toBeNull();
    expect(systemTab).not.toBeNull();

    expect(accessTab?.getAttribute('aria-selected')).toBe('true');
    expect(c.querySelector<HTMLElement>('#admin-panel-access')?.hidden).toBe(false);
    expect(c.querySelector<HTMLElement>('#admin-panel-updates')?.hidden).toBe(true);
    expect(c.querySelector<HTMLElement>('#admin-panel-plugins')?.hidden).toBe(true);
    expect(c.querySelector<HTMLElement>('#admin-panel-system')?.hidden).toBe(true);

    // Click Updates & Backups tab
    act(() => {
      updatesTab?.click();
    });
    expect(updatesTab?.getAttribute('aria-selected')).toBe('true');
    expect(c.querySelector<HTMLElement>('#admin-panel-updates')?.hidden).toBe(false);
    expect(c.querySelector<HTMLElement>('#admin-panel-access')?.hidden).toBe(true);

    // Keyboard navigation: ArrowRight -> plugins, End -> system, Home -> access, ArrowLeft -> system
    act(() => {
      updatesTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(pluginsTab?.getAttribute('aria-selected')).toBe('true');
    act(() => {
      pluginsTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect(systemTab?.getAttribute('aria-selected')).toBe('true');
    act(() => {
      systemTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(accessTab?.getAttribute('aria-selected')).toBe('true');
    act(() => {
      accessTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(systemTab?.getAttribute('aria-selected')).toBe('true');

    // Deep links: ?tab=plugins and #updates / #diagnostics / #plugin-settings
    const byQuery = mountAdmin('/admin?tab=plugins', adminClient);
    expect(byQuery.querySelector('#admin-tab-plugins')?.getAttribute('aria-selected')).toBe('true');

    const byHashUpdates = mountAdmin('/admin#updates', adminClient);
    expect(byHashUpdates.querySelector('#admin-tab-updates')?.getAttribute('aria-selected')).toBe('true');

    const byHashPlugins = mountAdmin('/admin#plugin-settings', adminClient);
    expect(byHashPlugins.querySelector('#admin-tab-plugins')?.getAttribute('aria-selected')).toBe('true');

    const byHashDiag = mountAdmin('/admin#diagnostics', adminClient);
    expect(byHashDiag.querySelector('#admin-tab-system')?.getAttribute('aria-selected')).toBe('true');
  });
});
