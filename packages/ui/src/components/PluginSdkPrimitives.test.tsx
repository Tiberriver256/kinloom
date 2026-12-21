// @vitest-environment jsdom
import { compileArchive, KinloomSiteConfigSchema } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { ArchiveProvider } from '../context/ArchiveProvider.js';
import {
  KinloomFooter,
  type KinloomUiPlugin,
  PluginAdminFeedbackBanner,
  PluginAdminFieldset,
  PluginAdminPanel,
  PluginFooterLink,
  PluginKpiGrid,
  PluginTopBarNavLink,
} from '../plugin-sdk.js';

const SITE_CONFIG = KinloomSiteConfigSchema.parse({
  site: {
    title: 'Example Archive',
    familyName: 'Jones',
    gedcomSourceName: 'EXAMPLE',
    description: 'Synthetic family history archive',
  },
  privacy: {
    livingCutoffYears: 110,
    referenceYear: 2026,
  },
});

const { bundle: EMPTY_BUNDLE } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
  narratives: [],
});

function renderDom(element: React.ReactElement): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('@kinloom/ui/plugin-sdk semantic wrappers and declarative footer links', () => {
  it('renders PluginAdminPanel, PluginAdminFieldset, PluginAdminFeedbackBanner, PluginKpiGrid, PluginTopBarNavLink, and PluginFooterLink', () => {
    const view = renderDom(
      <MemoryRouter initialEntries={['/support']}>
        <PluginAdminPanel
          heading="Sample Plugin Settings"
          subtitle="Manage sample plugin options."
          headerActions={<button type="button">Refresh</button>}
          dataTestId="sample-admin-panel"
        >
          <PluginAdminFeedbackBanner tone="error" dataTestId="sample-error-banner">
            Failed to load settings.
          </PluginAdminFeedbackBanner>
          <PluginKpiGrid
            dataTestId="sample-kpi-grid"
            items={[
              { key: 'total', label: 'Items', value: '42', meta: 'Updated today', valueTestId: 'kpi-items' },
            ]}
          />
          <PluginAdminFieldset legend="Visibility" description="Choose where links appear.">
            <p>Fieldset body</p>
          </PluginAdminFieldset>
          <nav>
            <PluginTopBarNavLink to="/support" active dataTestId="desktop-nav-link">
              Support
            </PluginTopBarNavLink>
            <ul>
              <PluginTopBarNavLink to="/support" variant="mobile" active dataTestId="mobile-nav-link">
                Support Mobile
              </PluginTopBarNavLink>
            </ul>
            <PluginFooterLink to="/support" active dataTestId="footer-router-link">
              Support Footer
            </PluginFooterLink>
            <PluginFooterLink to="https://archive.example.com/help" external dataTestId="footer-ext-link">
              External Help
            </PluginFooterLink>
          </nav>
        </PluginAdminPanel>
      </MemoryRouter>
    );

    try {
      const panel = view.container.querySelector('[data-testid="sample-admin-panel"]');
      const heading = panel?.querySelector('h2');
      expect(heading?.textContent).toBe('Sample Plugin Settings');
      expect(panel?.getAttribute('aria-labelledby')).toBe(heading?.id);

      const banner = view.container.querySelector('[data-testid="sample-error-banner"]');
      expect(banner?.getAttribute('role')).toBe('alert');
      expect(banner?.textContent).toBe('Failed to load settings.');

      expect(view.container.querySelector('[data-testid="kpi-items"]')?.textContent).toBe('42');
      expect(view.container.querySelector('fieldset > legend')?.textContent).toBe('Visibility');

      const desktopLink = view.container.querySelector<HTMLAnchorElement>('[data-testid="desktop-nav-link"]');
      expect(desktopLink?.getAttribute('aria-current')).toBe('page');
      expect(desktopLink?.getAttribute('href')).toBe('/support');

      const mobileLink = view.container.querySelector<HTMLAnchorElement>('[data-testid="mobile-nav-link"]');
      expect(mobileLink?.closest('li')).not.toBeNull();
      expect(mobileLink?.getAttribute('aria-current')).toBe('page');

      const footerRouterLink = view.container.querySelector<HTMLAnchorElement>(
        '[data-testid="footer-router-link"]'
      );
      expect(footerRouterLink?.getAttribute('aria-current')).toBe('page');

      const footerExtLink = view.container.querySelector<HTMLAnchorElement>(
        '[data-testid="footer-ext-link"]'
      );
      expect(footerExtLink?.getAttribute('href')).toBe('https://archive.example.com/help');
    } finally {
      view.unmount();
    }
  });

  it('renders custom plugin routes declaring footerLink in KinloomFooter without hardcoded plugin IDs', () => {
    const customPlugin: KinloomUiPlugin = {
      id: 'kinloom-custom-chronicle-ui',
      name: 'Custom Chronicle',
      routes: [
        {
          path: '/chronicles',
          navLabel: 'Chronicles',
          footerLink: {
            label: 'Family Chronicles',
          },
          component: () => <div>Chronicles</div>,
        },
      ],
    };

    const view = renderDom(
      <MemoryRouter initialEntries={['/chronicles']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={EMPTY_BUNDLE} plugins={[customPlugin]}>
          <KinloomFooter />
        </ArchiveProvider>
      </MemoryRouter>
    );

    try {
      const link = view.container.querySelector<HTMLAnchorElement>('footer a[href="/chronicles"]');
      expect(link).not.toBeNull();
      expect(link?.textContent).toBe('Family Chronicles');
      expect(link?.getAttribute('aria-current')).toBe('page');
    } finally {
      view.unmount();
    }
  });
});
