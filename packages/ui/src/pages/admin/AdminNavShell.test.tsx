import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
/** @vitest-environment jsdom */
import type {
  AdminChangelogsResponse,
  AdminDataSource,
  AdminDocsResponse,
  ArchiveBundle,
  ArchiveDataSource,
  KinloomSiteConfig,
} from '@kinloom/core';
import { compileArchive, getBuiltinAdminDocs, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { KinloomPluginProvider } from '../../plugins/PluginContext.js';
import { AdminPage } from '../AdminPage.js';
import { formatTabularIsoDate, middleTruncateIdentifier } from './adminHelpers.js';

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

const LocationProbe: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="admin-location-probe">{`${location.pathname}${location.search}${location.hash}`}</output>
      <button
        type="button"
        data-testid="admin-go-back"
        onClick={() => {
          navigate(-1);
        }}
      >
        Back
      </button>
    </>
  );
};

async function mountAdmin(
  initialEntries: string | readonly string[],
  adminClient: AdminDataSource
): Promise<HTMLDivElement> {
  const entries = typeof initialEntries === 'string' ? [initialEntries] : [...initialEntries];
  const plainDataSource: ArchiveDataSource = {
    loadArchive: async () => ({ bundle: testBundle, etag: '"r1"', notModified: false }),
    loadReadings: async () => null,
    admin: adminClient,
  };
  const c = document.createElement('div');
  document.body.append(c);
  const root = createRoot(c);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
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
            <LocationProbe />
            <AdminPage adminClient={adminClient} />
          </KinloomPluginProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );
    await Promise.resolve();
    await Promise.resolve();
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
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 0 });
  document.documentElement.style.removeProperty('--topbar-height');
  document.documentElement.style.removeProperty('--topbar-visible-offset');
  delete document.documentElement.dataset['topbarHidden'];
});

describe('AdminPage structured tab navigation & URL state (#128)', () => {
  const sampleDocs: AdminDocsResponse = {
    generated_at: '2026-11-28T00:00:00.000Z',
    core_docs: [...getBuiltinAdminDocs()],
    plugin_docs: [],
  };
  const sampleChangelogs: AdminChangelogsResponse = {
    generated_at: '2026-11-28T00:00:00.000Z',
    modules: [
      {
        id: '@kinloom/core',
        name: 'Kinloom Core',
        kind: 'module',
        current_version: '0.99.1',
        entries: [
          {
            version: '0.99.1',
            date: '2026-11-28',
            summary: 'Release 0.99.1',
            changes: [{ category: 'added', text: 'Admin URL sync.' }],
          },
        ],
      },
    ],
    plugins: [],
  };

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
    getAdminDocs: async () => sampleDocs,
    getChangelogs: async () => sampleChangelogs,
  };

  it('defaults to People & Access, syncs ?tab= via replace: true so Back exits cleanly, and supports keyboard roving tabs', async () => {
    const c = await mountAdmin(['/places', '/admin'], adminClient);

    const probe = () => c.querySelector('[data-testid="admin-location-probe"]')?.textContent ?? '';
    expect(probe()).toBe('/admin');

    const accessTab = c.querySelector<HTMLButtonElement>('#admin-tab-access');
    const updatesTab = c.querySelector<HTMLButtonElement>('#admin-tab-updates');
    const pluginsTab = c.querySelector<HTMLButtonElement>('#admin-tab-plugins');
    const systemTab = c.querySelector<HTMLButtonElement>('#admin-tab-system');
    expect(accessTab?.getAttribute('aria-selected')).toBe('true');

    act(() => {
      updatesTab?.click();
    });
    expect(updatesTab?.getAttribute('aria-selected')).toBe('true');
    expect(probe()).toBe('/admin?tab=updates');

    act(() => {
      pluginsTab?.click();
    });
    expect(pluginsTab?.getAttribute('aria-selected')).toBe('true');
    expect(probe()).toBe('/admin?tab=plugins');

    act(() => {
      accessTab?.click();
    });
    expect(accessTab?.getAttribute('aria-selected')).toBe('true');
    expect(probe()).toBe('/admin');

    act(() => {
      accessTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(updatesTab?.getAttribute('aria-selected')).toBe('true');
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
    act(() => {
      systemTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(systemTab?.getAttribute('aria-selected')).toBe('true');

    // Because tab switches use { replace: true }, browser Back exits /admin in a single step!
    act(() => {
      c.querySelector<HTMLButtonElement>('[data-testid="admin-go-back"]')?.click();
    });
    expect(probe()).toBe('/places');
  });

  it('syncs Diagnostics & Docs and Changelogs sub-filters into URL query parameters and resolves all hash deep links', async () => {
    const c = await mountAdmin('/admin?tab=system', adminClient);
    const probe = () => c.querySelector('[data-testid="admin-location-probe"]')?.textContent ?? '';

    const docSelect = c.querySelector<HTMLSelectElement>('select[aria-label="Jump to documentation topic"]');
    expect(docSelect).not.toBeNull();
    const secondDocVal = docSelect?.options[1]?.value ?? '';
    act(() => {
      if (docSelect && secondDocVal) {
        docSelect.value = secondDocVal;
        docSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(probe()).toContain(`doc=${encodeURIComponent(secondDocVal)}`);

    const coreDocsBtn = [...c.querySelectorAll<HTMLButtonElement>('#admin-docs button')].find(
      (b) => b.textContent === 'Core Guides'
    );
    const allDocsBtn = [...c.querySelectorAll<HTMLButtonElement>('#admin-docs button')].find(
      (b) => b.textContent === 'All'
    );
    act(() => {
      coreDocsBtn?.click();
    });
    expect(probe()).toContain('docsKind=core');
    act(() => {
      allDocsBtn?.click();
    });
    expect(probe()).not.toContain('docsKind=');

    const docsSearch = c.querySelector<HTMLInputElement>(
      'input[aria-label="Search administration documentation"]'
    );
    act(() => {
      if (docsSearch) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(docsSearch, 'backup');
        docsSearch.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    expect(probe()).toContain('docsQ=backup');
    act(() => {
      if (docsSearch) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(docsSearch, '');
        docsSearch.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    expect(probe()).not.toContain('docsQ=');

    const clModulesBtn = [...c.querySelectorAll<HTMLButtonElement>('#admin-changelogs button')].find(
      (b) => b.textContent === 'Modules'
    );
    const clAllBtn = [...c.querySelectorAll<HTMLButtonElement>('#admin-changelogs button')].find(
      (b) => b.textContent === 'All'
    );
    act(() => {
      clModulesBtn?.click();
    });
    expect(probe()).toContain('clKind=module');

    const clModSelect = c.querySelector<HTMLSelectElement>('select[aria-label="Filter by module or plugin"]');
    act(() => {
      if (clModSelect) {
        clModSelect.value = '@kinloom/core';
        clModSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(probe()).toContain('clMod=%40kinloom%2Fcore');
    act(() => {
      if (clModSelect) {
        clModSelect.value = 'all';
        clModSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(probe()).not.toContain('clMod=');

    const clCatSelect = c.querySelector<HTMLSelectElement>('select[aria-label="Filter by change category"]');
    act(() => {
      if (clCatSelect) {
        clCatSelect.value = 'added';
        clCatSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(probe()).toContain('clCat=added');
    act(() => {
      if (clCatSelect) {
        clCatSelect.value = 'all';
        clCatSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(probe()).not.toContain('clCat=');
    act(() => {
      clAllBtn?.click();
    });
    expect(probe()).not.toContain('clKind=');

    expect(
      (await mountAdmin('/admin?tab=plugins', adminClient))
        .querySelector('#admin-tab-plugins')
        ?.getAttribute('aria-selected')
    ).toBe('true');
    expect(
      (await mountAdmin('/admin#site-updates', adminClient))
        .querySelector('#admin-tab-updates')
        ?.getAttribute('aria-selected')
    ).toBe('true');
    expect(
      (await mountAdmin('/admin#plugin-settings', adminClient))
        .querySelector('#admin-tab-plugins')
        ?.getAttribute('aria-selected')
    ).toBe('true');
    expect(
      (await mountAdmin('/admin#admin-changelogs', adminClient))
        .querySelector('#admin-tab-system')
        ?.getAttribute('aria-selected')
    ).toBe('true');
    expect(
      (await mountAdmin('/admin#invites', adminClient))
        .querySelector('#admin-tab-access')
        ?.getAttribute('aria-selected')
    ).toBe('true');
    expect(
      (await mountAdmin('/admin#unknown-anchor', adminClient))
        .querySelector('#admin-tab-access')
        ?.getAttribute('aria-selected')
    ).toBe('true');

    expect(middleTruncateIdentifier('tok_short', 10, 6)).toBe('tok_short');
    expect(middleTruncateIdentifier('a1ba67a130459e662b49538193e8c2e2cdf4f19e', 10, 6)).toBe(
      'a1ba67a130\u2026f4f19e'
    );
    expect(formatTabularIsoDate('2026-11-05T09:04:00Z')).toBe('2026-11-05');
    expect(formatTabularIsoDate('2026-11-05T09:04:00Z', true)).toBe('2026-11-05 · 09:04\u00A0UTC');
  });

  it('syncs sticky admin tab bar with topbar auto-hide, scrolls back to tab top on switch, and preserves mobile card table CSS', async () => {
    Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 0 });
    document.documentElement.style.removeProperty('--topbar-height');
    document.documentElement.style.removeProperty('--topbar-visible-offset');
    delete document.documentElement.dataset['topbarHidden'];

    const windowScrollToSpy = vi.fn();
    const originalScrollTo = window.scrollTo;
    window.scrollTo = windowScrollToSpy;
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });

    try {
      const c = await mountAdmin('/admin', adminClient);
      const sentinel = c.querySelector<HTMLElement>('[data-sticky-subbar-sentinel="true"]');
      const navBar = c.querySelector<HTMLElement>('[data-testid="admin-nav-tabs"]');
      expect(sentinel).not.toBeNull();
      expect(navBar).not.toBeNull();
      expect(navBar?.getAttribute('data-stuck')).toBe('false');

      // Simulate scrolling past the sticky tab bar sentinel
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 420 });
      const sentinelRectSpy = vi.spyOn(sentinel as HTMLElement, 'getBoundingClientRect').mockReturnValue({
        top: -120,
        bottom: -120,
        left: 0,
        right: 390,
        width: 390,
        height: 0,
        x: 0,
        y: -120,
        toJSON: () => ({}),
      });
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(navBar?.getAttribute('data-stuck')).toBe('true');

      // Switching tabs while scrolled down scrolls back up to the top of the tab bar with topbar clearance
      const updatesTab = c.querySelector<HTMLButtonElement>('#admin-tab-updates');
      act(() => {
        updatesTab?.click();
      });
      expect(windowScrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ top: 300 }));

      // When the full topbar height is present, targetScrollY offsets by fullTopbarHeight
      document.documentElement.style.setProperty('--topbar-height', '58px');
      const pluginsTab = c.querySelector<HTMLButtonElement>('#admin-tab-plugins');
      act(() => {
        pluginsTab?.click();
      });
      expect(windowScrollToSpy).toHaveBeenLastCalledWith(expect.objectContaining({ top: 242 }));

      // When the sentinel is within 220px of the topbar, scroll all the way to 0 so the banner is never half-clipped
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 260 });
      sentinelRectSpy.mockReturnValue({
        top: -40,
        bottom: -40,
        left: 0,
        right: 390,
        width: 390,
        height: 0,
        x: 0,
        y: -40,
        toJSON: () => ({}),
      });
      const systemTab = c.querySelector<HTMLButtonElement>('#admin-tab-system');
      act(() => {
        systemTab?.click();
      });
      expect(windowScrollToSpy).toHaveBeenLastCalledWith(expect.objectContaining({ top: 0 }));

      // Ensure there is no duplicate id="diagnostics" element in the DOM
      expect(c.querySelectorAll('#diagnostics').length).toBe(1);

      const here = dirname(fileURLToPath(import.meta.url));
      const css = readFileSync(resolve(here, 'AdminNavShell.module.css'), 'utf8');
      expect(css).toContain('transform: translateY(calc(-1 * var(--topbar-height)));');
      expect(css).toContain('.admin-nav-bar[data-stuck="true"]');
      expect(css).toContain('@supports (animation-timeline: scroll(self inline))');
      expect(css).toContain('.admin-nav-bar[data-overflowing="true"]');
      expect(css).not.toContain('margin-inline 220ms');
      expect(css).toContain('margin-inline: -16px;');
      expect(css).toContain('@media (max-width: 680px)');
    } finally {
      document.documentElement.style.removeProperty('--topbar-height');
      rafSpy.mockRestore();
      window.scrollTo = originalScrollTo;
      Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 0 });
      document.documentElement.style.removeProperty('--topbar-height');
      document.documentElement.style.removeProperty('--topbar-visible-offset');
      delete document.documentElement.dataset['topbarHidden'];
    }
  });
});
