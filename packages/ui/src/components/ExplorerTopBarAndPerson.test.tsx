/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ArchiveBundle,
  ArchiveDataSource,
  KinloomSiteConfig,
  Narrative,
  Person,
  Place,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { COMMAND_BAR_QUICK_ACTIONS } from '../lib/searchPreview.js';
import { formatEventCount, KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { EvidencePage } from '../pages/EvidencePage.js';
import { PersonPage } from '../pages/PersonPage.js';
import { TreePage } from '../pages/TreePage.js';
import { ExplorerTopBar, resolveOverflowNavSection } from './ExplorerTopBar.js';
import { GlobalSearchModal } from './GlobalSearchModal.js';
import { SourceReaderDrawer } from './SourceReaderDrawer.js';
import { resolveSharePageContext } from './share/TopBarShareModal.js';
import { AuthStatusBanner, getInviteStripDismissKey } from './wiki/AuthStatusBanner.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Barton Historical Archive',
    familyName: 'Barton Family',
    gedcomSourceName: 'BARTON_UI_TEST',
  },
});

function buildTestBundle(narratives: Narrative[]): ArchiveBundle {
  const { bundle } = compileArchive({
    siteConfig,
    mode: 'public',
    people: [
      {
        id: 'p_clara',
        slug: 'clara-barton',
        full_name: 'Clara Barton',
        given_name: 'Clara',
        surname: 'Barton',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        birth_edtf: '1821-12-25',
        death_edtf: '1912-04-12',
        portrait_url: null,
      },
      {
        id: 'p_stephen',
        slug: 'stephen-barton',
        full_name: 'Stephen Barton',
        given_name: 'Stephen',
        surname: 'Barton',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        birth_edtf: '1774-08-18',
        death_edtf: '1862-03-21',
        portrait_url: null,
      },
    ],
    places: [],
    events: [],
    sources: [
      {
        id: 'src_1821',
        citation: 'Oxford Vital Register (1821)',
        source_type: 'vital_record',
      },
      {
        id: 'src_1850',
        citation: '1850 U.S. Federal Census, Worcester County, Massachusetts, Roll 344, Page 192.',
        source_type: 'census',
      },
    ],
    kinship: [],
    narratives,
  });
  return bundle;
}

const activeTestUnmounts = new Set<() => void>();

afterEach(() => {
  for (const cleanup of [...activeTestUnmounts]) {
    cleanup();
  }
  activeTestUnmounts.clear();
});

function renderIntoDom(element: React.ReactElement): {
  container: HTMLDivElement;
  unmount: () => void;
} {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  let unmounted = false;
  const unmount = (): void => {
    if (unmounted) {
      return;
    }
    unmounted = true;
    activeTestUnmounts.delete(unmount);
    act(() => {
      root.unmount();
    });
    container.remove();
  };
  activeTestUnmounts.add(unmount);
  return {
    container,
    unmount,
  };
}

async function waitForLazySelector(
  parent: ParentNode,
  selector: string,
  timeoutMs = 2000
): Promise<Element | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = parent.querySelector(selector);
    if (found) {
      return found;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
  return parent.querySelector(selector);
}

describe('ExplorerTopBar mobile & account menu behavior', () => {
  it('renders compact account pill with initials and Source Reader item inside menu when signed in', async () => {
    const bundle = buildTestBundle([]);
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: null, notModified: false }),
      loadReadings: async () => ({
        version: 1,
        documents: {
          src_1821: {
            source_id: 'src_1821',
            title: 'Oxford Vital Register',
            author: 'Town Clerk',
            provenance: 'Public Town Archive',
            pages: [{ page: 1, label: 'Page 1', file: 'p1.txt', text: 'Clara Barton born Dec 25, 1821.' }],
          },
        },
        event_page_map: {},
      }),
      logout: async () => {},
    };

    const { container, unmount } = renderIntoDom(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={bundle}
          dataSource={dataSource}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'admin',
            displayName: 'Morgan Reid',
          }}
        >
          <ExplorerTopBar />
          <SourceReaderDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const accountBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Account menu for Morgan Reid"]'
    );
    expect(accountBtn).not.toBeNull();
    expect(accountBtn?.querySelector('.topbar-account-avatar')?.getAttribute('data-initials')).toBe('MR');
    // Old cluttered mobile "Find" button is removed in favor of compact icon search button
    const buttonTexts = [...container.querySelectorAll('button')].map((b) => b.textContent?.trim());
    expect(buttonTexts).not.toContain('Find');
    expect(container.querySelector('button[aria-label="Search archive"]')).not.toBeNull();

    act(() => {
      accountBtn?.click();
    });
    await vi.waitFor(() => {
      expect(container.querySelector('.topbar-account-menu')).not.toBeNull();
    });

    const menu = container.querySelector('.topbar-account-menu');
    expect(menu?.textContent).toContain('Morgan Reid');
    expect(menu?.textContent).toContain('Source Reader');
    expect(menu?.textContent).toContain('Revision History');
    expect(menu?.textContent).toContain('Site Administration');
    expect(menu?.textContent).toContain('Sign Out');

    const sourcesItem = [...(menu?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Source Reader'
    );
    act(() => {
      sourcesItem?.click();
    });
    expect(container.querySelector('[aria-label="Source Reader"]')).not.toBeNull();

    unmount();
  });

  it('renders mobile Archive menu with Source Reader when signed out', () => {
    const bundle = buildTestBundle([]);
    const { container, unmount } = renderIntoDom(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(container.querySelector('button[aria-label^="Account menu for"]')).toBeNull();
    const menuBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Archive menu"]');
    expect(menuBtn).not.toBeNull();

    act(() => {
      menuBtn?.click();
    });

    const menu = container.querySelector('.topbar-account-menu');
    expect(menu?.textContent).toContain('Source Reader');
    expect(menu?.textContent).toContain('Evidence & Sources');
    expect(menu?.textContent).toContain('Kinship Finder');
    expect(menu?.textContent).not.toContain('Sign Out');

    unmount();
  });

  it('keeps Sign in for lasting access accessible in ExplorerTopBar and Archive menu after invite strip is dismissed', async () => {
    window.sessionStorage.clear();
    const bundle = buildTestBundle([]);
    const { container, unmount } = renderIntoDom(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={bundle}
          session={{
            authenticated: false,
            principal_kind: 'invite_viewer',
            role: 'viewer',
            inviteLabel: 'Summer Reunion',
          }}
        >
          <AuthStatusBanner />
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );

    // While invite strip is visible, Sign in for lasting access is deduplicated from topbar and Mobile Menu
    const topbarSignInBeforeDismiss = [...container.querySelectorAll('header button')].filter(
      (b) => b.textContent?.trim() === 'Sign in for lasting access'
    );
    expect(topbarSignInBeforeDismiss).toHaveLength(0);

    const dismissBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss family invite notice"]'
    );
    act(() => {
      dismissBtn?.click();
    });
    expect(container.querySelector('.wiki-auth-banner')).toBeNull();
    expect(window.sessionStorage.getItem(getInviteStripDismissKey('Summer Reunion'))).toBe('1');

    // Top-bar fallback sign-in button appears immediately and stays visible on mobile (not desktop-only)
    const topbarSignInAfterDismiss = container.querySelector<HTMLButtonElement>(
      'header button[aria-label="Sign in for lasting access"]'
    );
    expect(topbarSignInAfterDismiss).not.toBeNull();
    expect(topbarSignInAfterDismiss?.className).toContain('topbar-invite-signin-btn');
    expect(topbarSignInAfterDismiss?.className).not.toContain('nav-pill-desktop-only');

    topbarSignInAfterDismiss?.focus();
    await act(async () => {
      topbarSignInAfterDismiss?.click();
    });
    const topbarDialog = await waitForLazySelector(
      container,
      'dialog[aria-label="Sign in to family archive"]'
    );
    expect(topbarDialog).not.toBeNull();
    expect(topbarDialog?.textContent).toContain('Summer Reunion');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('dialog[aria-label="Sign in to family archive"]')).toBeNull();
    expect(document.activeElement).toBe(topbarSignInAfterDismiss);

    // Mobile/archive menu still provides Sign in for lasting access and opens SignInModal
    const menuBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Archive menu"]');
    act(() => {
      menuBtn?.click();
    });
    const menuSignInBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('.topbar-account-menu a, .topbar-account-menu button'),
    ].find((b) => b.textContent?.trim() === 'Sign in for lasting access');
    expect(menuSignInBtn).not.toBeNull();
    await act(async () => {
      menuSignInBtn?.click();
    });
    expect(
      await waitForLazySelector(container, 'dialog[aria-label="Sign in to family archive"]')
    ).not.toBeNull();

    unmount();
    window.sessionStorage.clear();
  });

  it('never renders invite status banner or top-bar sign-in trigger for static demo, anonymous, or signed-in member sessions', () => {
    window.sessionStorage.clear();
    const bundle = buildTestBundle([]);
    const nonInviteSessions = [
      undefined,
      { authenticated: false, principal_kind: 'anonymous' as const },
      {
        authenticated: true,
        principal_kind: 'user' as const,
        role: 'viewer' as const,
        email: 'viewer@example.org',
        displayName: 'Alex Viewer',
      },
      {
        authenticated: true,
        principal_kind: 'user' as const,
        role: 'editor' as const,
        email: 'editor@example.org',
        displayName: 'Alex Editor',
      },
      {
        authenticated: true,
        principal_kind: 'user' as const,
        role: 'admin' as const,
        email: 'admin@example.org',
        displayName: 'Alex Admin',
      },
    ];

    for (const session of nonInviteSessions) {
      const { container, unmount } = renderIntoDom(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle} session={session}>
            <AuthStatusBanner />
            <ExplorerTopBar />
          </ArchiveProvider>
        </MemoryRouter>
      );
      expect(container.querySelector('.wiki-auth-banner')).toBeNull();
      expect(container.querySelector('header button[aria-label="Sign in for lasting access"]')).toBeNull();
      unmount();
    }
  });

  it('classifies overflow routes for mobile Trunk Test orientation, highlights menu triggers, uses utility chrome for Reading Room, and unifies controlled vocabulary (#96)', () => {
    const pluginRoutes = [
      { pluginId: 'recipes', path: '/recipes', navLabel: 'Recipes', navMatchPrefix: '/recipes' },
      { pluginId: 'notes', path: '/notes', navMatchPrefix: '/notes' },
    ];
    expect(resolveOverflowNavSection('/', pluginRoutes)).toBeNull();
    expect(resolveOverflowNavSection('/person/clara-barton', pluginRoutes)).toBeNull();
    expect(resolveOverflowNavSection('/places', pluginRoutes)).toBeNull();
    expect(resolveOverflowNavSection('/time', pluginRoutes)).toBeNull();
    expect(resolveOverflowNavSection('/tree', pluginRoutes)).toBeNull();
    expect(resolveOverflowNavSection('/map', pluginRoutes)).toBeNull();
    expect(resolveOverflowNavSection('/evidence', pluginRoutes)).toEqual({
      id: 'evidence',
      label: 'Evidence',
      inDesktopAccountMenu: false,
    });
    expect(resolveOverflowNavSection('/evidence/src_census_1850', pluginRoutes)).toEqual({
      id: 'evidence',
      label: 'Evidence',
      inDesktopAccountMenu: false,
    });
    expect(resolveOverflowNavSection('/kinship', pluginRoutes)).toEqual({
      id: 'kinship',
      label: 'Kinship',
      inDesktopAccountMenu: false,
    });
    expect(resolveOverflowNavSection('/changes', pluginRoutes)).toEqual({
      id: 'changes',
      label: 'Revision History',
      inDesktopAccountMenu: true,
    });
    expect(resolveOverflowNavSection('/admin', pluginRoutes)).toEqual({
      id: 'admin',
      label: 'Site Administration',
      inDesktopAccountMenu: true,
    });
    expect(resolveOverflowNavSection('/recipes/apple-pie', pluginRoutes)).toEqual({
      id: 'plugin:recipes:/recipes',
      label: 'Recipes',
      inDesktopAccountMenu: false,
    });
    expect(resolveOverflowNavSection('/notes/1', pluginRoutes)).toEqual({
      id: 'plugin:notes:/notes',
      label: 'notes',
      inDesktopAccountMenu: false,
    });

    const bundle = buildTestBundle([]);
    // Signed-out visitor on /kinship gets active Trunk Test marker on Archive menu, uniform nav links, and utility-styled Reading Room
    const kinshipView = renderIntoDom(
      <MemoryRouter initialEntries={['/kinship']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const archiveBtn = kinshipView.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Archive menu"]'
    );
    expect(archiveBtn?.dataset['activeSection']).toBe('Kinship');
    expect(archiveBtn?.getAttribute('aria-description')).toBe('Current section: Kinship');
    expect(archiveBtn?.className).toContain('topbar-menu-active-mobile');
    expect(kinshipView.container.querySelectorAll('nav[aria-label="Primary"] a.nav-axis')).toHaveLength(0);
    const desktopSourcesBtn = [...kinshipView.container.querySelectorAll('header button')].find(
      (b) => b.textContent?.trim() === 'Sources'
    );
    expect(desktopSourcesBtn).toBeUndefined();
    kinshipView.unmount();

    // Signed-in admin on /changes highlights Account menu trigger for both mobile and desktop
    const changesView = renderIntoDom(
      <MemoryRouter initialEntries={['/changes']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={bundle}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'admin',
            displayName: 'Morgan Reid',
          }}
        >
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const accountBtn = changesView.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Account menu for Morgan Reid"]'
    );
    expect(accountBtn?.dataset['activeSection']).toBe('Revision History');
    expect(accountBtn?.className).toContain('topbar-menu-active-mobile');
    expect(accountBtn?.className).toContain('topbar-menu-active-desktop');
    changesView.unmount();

    // Controlled vocabulary consistency
    expect(KINLOOM_VOCABULARY.nav.recentChanges).toBe('Revision History');
    expect(KINLOOM_VOCABULARY.stewardship.fieldReportsHeading).toBe('Revision History');
    expect(formatEventCount(1)).toBe('1 event');
    expect(formatEventCount(7)).toBe('7 events');
    expect(COMMAND_BAR_QUICK_ACTIONS.map((a) => a.label)).toEqual([
      'Open Tree',
      'Open Map',
      'Open Kinship',
      'Open Evidence',
    ]);
  });

  it('enforces <=7 desktop primary nav items with More overflow menu, aligns plugin icon gaps, adds Mobile Menu scrim, and enforces #111 CSS contracts', () => {
    const bundle = buildTestBundle([]);
    const recipesPlugin = {
      id: 'recipes-test',
      name: 'Recipes',
      routes: [
        {
          path: '/recipes',
          navLabel: 'Recipes',
          navMatchPrefix: '/recipes',
          navIcon: <span data-testid="recipe-icon">R</span>,
          component: () => <div>Recipes</div>,
        },
      ],
    };

    const { container, unmount } = renderIntoDom(
      <MemoryRouter initialEntries={['/recipes']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle} plugins={[recipesPlugin]}>
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );

    // Desktop primary nav has <= 7 top-level items (6 core links + 1 More trigger)
    const topLevelControls = container.querySelectorAll(
      'nav[aria-label="Primary"] > a, nav[aria-label="Primary"] > .topbar-more-wrap > button'
    );
    expect(topLevelControls.length).toBeLessThanOrEqual(7);
    expect(topLevelControls.length).toBe(7);

    // More trigger reflects active state when visiting a plugin route and opens grouped overflow links
    const moreBtn = container.querySelector<HTMLButtonElement>('button[aria-label="More archive sections"]');
    expect(moreBtn).not.toBeNull();
    expect(moreBtn?.className).toContain('active');
    act(() => {
      moreBtn?.click();
    });
    const moreMenu = container.querySelector('.topbar-more-menu');
    expect(moreMenu?.textContent).toContain('Kinship');
    expect(moreMenu?.textContent).toContain('Recipes');
    expect(moreMenu?.querySelector('[data-testid="recipe-icon"]')).not.toBeNull();

    // Escape closes More menu and returns focus to trigger
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('.topbar-more-menu')).toBeNull();

    // Mobile Menu opens with backdrop scrim, tucks onboarding reset inside quiet <details>, and closes on scrim click
    const menuBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Archive menu"]');
    act(() => {
      menuBtn?.click();
    });
    const scrim = container.querySelector<HTMLDivElement>('[data-testid="mobile-menu-scrim"]');
    expect(scrim).not.toBeNull();
    expect(container.querySelector('.topbar-account-menu details.topbar-quiet-reset')).not.toBeNull();
    expect(
      container.querySelector('.topbar-account-menu button.topbar-shortcuts-item')?.textContent?.trim()
    ).toBe('Keyboard Shortcuts');
    const keyboardPrefsGroup = container.querySelector(
      '.topbar-account-menu [aria-label="Keyboard preferences"]'
    );
    expect(keyboardPrefsGroup?.closest('li')?.className).toContain('topbar-shortcuts-item');
    expect(
      container.querySelector('.topbar-account-menu [aria-label="Guide and help"]')?.textContent
    ).toContain('Archive Guide');

    // Pointerdown on scrim must NOT unmount scrim prematurely (prevents mobile touch click-through)
    act(() => {
      scrim?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="mobile-menu-scrim"]')).not.toBeNull();
    expect(container.querySelector('.topbar-account-menu')).not.toBeNull();

    const scrimClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => {
      scrim?.dispatchEvent(scrimClick);
    });
    expect(scrimClick.defaultPrevented).toBe(true);
    expect(container.querySelector('.topbar-account-menu')).toBeNull();
    expect(container.querySelector('[data-testid="mobile-menu-scrim"]')).toBeNull();

    unmount();

    // Verify CSS hygiene and Issue #111 stylesheet contracts
    const here = dirname(fileURLToPath(import.meta.url));
    const topBarCss = readFileSync(resolve(here, 'ExplorerTopBar.module.css'), 'utf8');
    const wikiChromeCss = readFileSync(resolve(here, 'wiki/WikiChrome.module.css'), 'utf8');
    const wikiAuthCss = readFileSync(resolve(here, 'wiki/WikiAuth.module.css'), 'utf8');
    const searchCss = readFileSync(resolve(here, 'GlobalSearchModal.module.css'), 'utf8');

    expect(topBarCss).toContain('.topbar-mobile-scrim');
    expect(topBarCss).toContain('background: var(--backdrop-drawer);');
    expect(topBarCss).toContain('@media (pointer: coarse)');
    expect(topBarCss).toContain('.topbar-shortcuts-item');
    expect(topBarCss).toMatch(/\.nav-pill\s*\{[^}]*gap:\s*[678]px;/);
    expect(wikiChromeCss).toMatch(/\.topbar-account-item\s*\{[^}]*gap:\s*[678]px;/);
    expect(wikiAuthCss).toMatch(/\.wiki-auth-banner\s*\{[^}]*font-family:\s*var\(--font-ui\);/);
    expect(wikiAuthCss).toContain('flex-wrap: wrap;');
    expect(searchCss).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));');
    expect(searchCss).toContain('border-color: transparent;');
  });

  it('keeps Evidence pinned on compact desktop (1024px-1279px) while moving Kinship into More', () => {
    const bundle = buildTestBundle([]);
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query.includes('min-width: 1024px') && query.includes('max-width: 1279px'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });

    try {
      const { container, unmount } = renderIntoDom(
        <MemoryRouter initialEntries={['/evidence']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
            <ExplorerTopBar />
          </ArchiveProvider>
        </MemoryRouter>
      );

      const directLinks = [...container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Primary"] > a')];
      expect(directLinks.map((a) => a.textContent?.trim())).toEqual([
        'People',
        'Places',
        'Evidence',
        'Time',
        'Tree',
        'Map',
      ]);
      const evidenceLink = directLinks.find((a) => a.textContent?.trim() === 'Evidence');
      expect(evidenceLink?.getAttribute('aria-current')).toBe('page');

      const moreBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="More archive sections"]'
      );
      expect(moreBtn).not.toBeNull();
      expect(moreBtn?.className).not.toContain('active');

      act(() => {
        moreBtn?.click();
      });

      const moreMenu = container.querySelector('.topbar-more-menu');
      expect(moreMenu?.textContent).not.toContain('Evidence');
      expect(moreMenu?.textContent).toContain('Kinship');
      unmount();

      // Reading-document subpath /evidence/:sourceId also keeps Evidence active in desktop nav and mobile menu
      const subRouteView = renderIntoDom(
        <MemoryRouter initialEntries={['/evidence/src_census_1850']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
            <ExplorerTopBar />
          </ArchiveProvider>
        </MemoryRouter>
      );
      const subDirectLinks = [
        ...subRouteView.container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Primary"] > a'),
      ];
      const subEvidenceLink = subDirectLinks.find((a) => a.textContent?.trim() === 'Evidence');
      expect(subEvidenceLink?.getAttribute('aria-current')).toBe('page');

      const accountTrigger = subRouteView.container.querySelector<HTMLButtonElement>(
        'button[aria-label*="menu"], button[aria-label*="Menu"], button[aria-label*="Archive"]'
      );
      if (accountTrigger) {
        act(() => {
          accountTrigger.click();
        });
        const mobileEvidenceLink = subRouteView.container.querySelector<HTMLAnchorElement>(
          '.topbar-account-item-mobile-only a[href="/evidence"]'
        );
        expect(mobileEvidenceLink?.getAttribute('aria-current')).toBe('page');
      }
      subRouteView.unmount();
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it('opens Source Reader from EvidenceBanner when readable documents exist and hides the button when none exist', async () => {
    const bundle = buildTestBundle([]);
    const dataSourceWithReadings: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: null, notModified: false }),
      loadReadings: async () => ({
        version: 1,
        documents: {
          src_1821: {
            source_id: 'src_1821',
            title: 'Oxford Vital Register',
            author: 'Town Clerk',
            provenance: 'Public Town Archive',
            pages: [{ page: 1, label: 'Page 1', file: 'p1.txt', text: 'Clara Barton born Dec 25, 1821.' }],
          },
        },
        event_page_map: {},
      }),
    };

    const withReadings = renderIntoDom(
      <MemoryRouter initialEntries={['/evidence']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle} dataSource={dataSourceWithReadings}>
          <EvidencePage />
          <SourceReaderDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const openReaderBtn = await waitForLazySelector(withReadings.container, '.evidence-source-reader-btn');
    expect(openReaderBtn).not.toBeNull();
    expect(openReaderBtn?.textContent?.trim()).toBe('Open Source Reader');

    act(() => {
      (openReaderBtn as HTMLButtonElement | null)?.focus();
      (openReaderBtn as HTMLButtonElement | null)?.click();
    });
    expect(withReadings.container.querySelector('dialog[aria-label="Source Reader"][open]')).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(withReadings.container.querySelector('dialog[aria-label="Source Reader"][open]')).toBeNull();
    expect(document.activeElement).toBe(openReaderBtn);
    withReadings.unmount();

    const emptyReadingsDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: null, notModified: false }),
      loadReadings: async () => ({ version: 1, documents: {}, event_page_map: {} }),
    };

    const withoutReadings = renderIntoDom(
      <MemoryRouter initialEntries={['/evidence']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle} dataSource={emptyReadingsDataSource}>
          <EvidencePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(withoutReadings.container.querySelector('.evidence-source-reader-btn')).toBeNull();
    withoutReadings.unmount();
  });
});

describe('PersonPage biography narratives and plain-English copy', () => {
  it('renders linked narratives safely without XSS, supports expand/collapse, and avoids build jargon', () => {
    const longBody = [
      '## Early Years in Oxford',
      '',
      'Born in **Oxford, Massachusetts**, Clara learned nursing at home and read *widely*.',
      '',
      `${'She kept detailed family letters across decades of service in New England and Washington. '.repeat(8)}`,
      '',
      '- Founded school in Bordentown',
      '- Avoided unsafe [clicked link](javascript:alert(1)) while keeping [Red Cross](https://example.org/history)',
    ].join('\n');

    const secondNarrative: Narrative = {
      id: 'nar_later_years',
      slug: 'later-years',
      title: 'Later Relief Work',
      summary: 'Organizing relief across the United States.',
      date_edtf: '1881/1912',
      person_ids: ['p_clara'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      body_md: 'Led disaster relief missions across states for more than two decades.',
    };

    const bundle = buildTestBundle([
      {
        id: 'nar_early',
        slug: 'early-years',
        title: 'Oxford Childhood & Teaching',
        summary: 'Formative years in Worcester County.',
        date_edtf: '1821/1854',
        person_ids: ['p_clara'],
        place_ids: [],
        event_ids: [],
        source_ids: ['src_1821'],
        body_md: longBody,
      },
      secondNarrative,
    ]);

    const { container, unmount } = renderIntoDom(
      <MemoryRouter initialEntries={['/person/clara-barton']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const bioSection = container.querySelector('section[aria-label="Biography"]');
    expect(bioSection).not.toBeNull();
    expect(bioSection?.textContent).toContain('Oxford Childhood & Teaching');
    expect(bioSection?.textContent).toContain('1821–1854');
    expect(bioSection?.querySelector('strong')?.textContent).toBe('Oxford, Massachusetts');
    expect(bioSection?.querySelector('em')?.textContent).toBe('widely');
    expect(bioSection?.querySelector('h4')?.textContent).toBe('Early Years in Oxford');
    expect(bioSection?.querySelectorAll('.archival-md-list li').length).toBe(2);

    // Sources are collapsed on screen (kept in DOM for @media print) behind a Sources (N) toggle and expand on click
    expect(bioSection?.querySelector('.person-biography-sources.is-collapsed-screen')).not.toBeNull();
    const sourcesToggleBtn = [...(bioSection?.querySelectorAll('button') ?? [])].find((b) =>
      b.textContent?.includes('Sources (1)')
    );
    expect(sourcesToggleBtn?.getAttribute('aria-expanded')).toBe('false');
    act(() => {
      sourcesToggleBtn?.click();
    });
    expect(sourcesToggleBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(bioSection?.querySelector('.person-biography-sources.is-collapsed-screen')).toBeNull();
    expect(bioSection?.querySelectorAll('.person-biography-source-list li').length).toBe(1);
    expect(bioSection?.querySelector('.person-biography-source-text')?.textContent).toContain(
      'Oxford Vital Register (1821)'
    );

    // Unsafe javascript: URL must NOT produce an <a> tag, while https:// link renders safely
    const links = [...(bioSection?.querySelectorAll('a') ?? [])];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.org/history']);
    expect(bioSection?.textContent).toContain('clicked link');

    // Long narrative starts collapsed and expands on click
    const collapsedBody = bioSection?.querySelector('.person-biography-body.is-collapsed');
    expect(collapsedBody).not.toBeNull();
    const expandBtn = [...(bioSection?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Read full biography'
    );
    expect(expandBtn).not.toBeNull();
    act(() => {
      expandBtn?.click();
    });
    expect(bioSection?.querySelector('.person-biography-body.is-collapsed')).toBeNull();

    // Second narrative expands via "Read 1 more biography"
    expect(bioSection?.textContent).not.toContain('Later Relief Work');
    const moreStoriesBtn = [...(bioSection?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Read 1 more biography'
    );
    expect(moreStoriesBtn).not.toBeNull();
    act(() => {
      moreStoriesBtn?.click();
    });
    expect(bioSection?.textContent).toContain('Later Relief Work');

    // Plain-English empty state with zero technical jargon
    expect(container.textContent).toContain('No dated events recorded yet for Clara Barton.');
    expect(container.textContent).not.toContain('in this build');

    unmount();
  });

  it('scopes biography narratives strictly to subject_person_id and renders shared essays under collapsed Family Stories', () => {
    const bundle = buildTestBundle([
      {
        id: 'nar_clara_life',
        slug: 'clara-full-life',
        kind: 'biography',
        subject_person_id: 'p_clara',
        title: 'Clara Barton: Full Life',
        summary: 'Biography centered on Clara Barton.',
        date_edtf: '1821/1912',
        person_ids: ['p_clara', 'p_stephen'],
        place_ids: [],
        event_ids: [],
        source_ids: ['src_1821', 'src_1850'],
        body_md: 'Clara Barton grew up in Oxford with her father Stephen Barton.',
      },
      {
        id: 'nar_oxford_homestead',
        slug: 'oxford-homestead-essay',
        kind: 'family_story',
        title: 'The Oxford Homestead Lineage',
        summary: 'Shared family essay spanning two generations.',
        date_edtf: '1774/1912',
        person_ids: ['p_clara', 'p_stephen'],
        place_ids: [],
        event_ids: [],
        source_ids: ['src_1850'],
        body_md: 'Multi-generation account of the Barton family farm in Oxford.',
      },
    ]);

    // On subject's page (Clara): Biography shows Clara's bio with collapsed Sources (2), Family Stories shows essay collapsed
    const claraView = renderIntoDom(
      <MemoryRouter initialEntries={['/person/clara-barton']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const claraBio = claraView.container.querySelector('section[aria-label="Biography"]');
    expect(claraBio?.textContent).toContain('Clara Barton: Full Life');
    expect(claraBio?.textContent).not.toContain('The Oxford Homestead Lineage');
    expect(claraBio?.querySelector('.person-biography-sources.is-collapsed-screen')).not.toBeNull();

    const claraSourcesBtn = [...(claraBio?.querySelectorAll('button') ?? [])].find((b) =>
      b.textContent?.includes('Sources (2)')
    );
    expect(claraSourcesBtn?.getAttribute('aria-expanded')).toBe('false');
    act(() => {
      claraSourcesBtn?.click();
    });
    expect(claraSourcesBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(claraBio?.querySelector('.person-biography-sources.is-collapsed-screen')).toBeNull();
    expect(claraBio?.querySelectorAll('.person-biography-source-list li').length).toBe(2);

    const claraStories = claraView.container.querySelector('section[aria-label="Family Stories"]');
    expect(claraStories?.textContent).toContain('The Oxford Homestead Lineage');
    expect(claraStories?.textContent).toContain('Shared family essay spanning two generations.');
    expect(claraStories?.textContent).not.toContain('Multi-generation account of the Barton family farm');

    const readStoryBtn = [...(claraStories?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Read story'
    );
    expect(readStoryBtn?.getAttribute('aria-expanded')).toBe('false');
    act(() => {
      readStoryBtn?.click();
    });
    expect(readStoryBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(claraStories?.textContent).toContain('Multi-generation account of the Barton family farm');
    claraView.unmount();

    // On co-mentioned relative's page (Stephen): Clara's biography MUST NOT appear anywhere
    const stephenView = renderIntoDom(
      <MemoryRouter initialEntries={['/person/stephen-barton']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(stephenView.container.querySelector('section[aria-label="Biography"]')).toBeNull();
    expect(stephenView.container.textContent).not.toContain('Clara Barton: Full Life');

    const stephenStories = stephenView.container.querySelector('section[aria-label="Family Stories"]');
    expect(stephenStories?.textContent).toContain('The Oxford Homestead Lineage');
    stephenView.unmount();
  });

  it('shows + Add parent / + Add spouse / + Add child on PersonPage for editors even with 0 relatives and hides them for viewers', async () => {
    const bundle = buildTestBundle([]);

    // Read-only viewer on a root ancestor with 0 kinship edges sees no empty strip or add buttons
    const viewerRender = renderIntoDom(
      <MemoryRouter initialEntries={['/person/stephen-barton']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(viewerRender.container.querySelector('.person-family-strip')).toBeNull();
    expect(viewerRender.container.textContent).not.toContain('+ Add parent');
    viewerRender.unmount();

    // Signed-in editor sees Parents, Spouse, Children rows with contextual add buttons
    const editorRender = renderIntoDom(
      <MemoryRouter initialEntries={['/person/stephen-barton']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={bundle}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'editor',
            displayName: 'Morgan Reid',
          }}
        >
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const familyStrip = editorRender.container.querySelector('[aria-label="Immediate family connections"]');
    expect(familyStrip).not.toBeNull();
    const addButtons = [...(familyStrip?.querySelectorAll('button') ?? [])].map((b) => b.textContent?.trim());
    expect(addButtons).toEqual(['+ Add parent', '+ Add spouse', '+ Add child']);

    const addParentBtn = [...(familyStrip?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent?.trim() === '+ Add parent'
    );
    act(() => {
      addParentBtn?.click();
    });
    const dialog = await waitForLazySelector(
      editorRender.container,
      'dialog[aria-label="Add parent of Stephen Barton"]'
    );
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Create new person');
    expect(dialog?.textContent).toContain('Link existing person');

    editorRender.unmount();
  });

  it('shows + Add Person button on TreePage for editors and hides it for read-only viewers', async () => {
    const bundle = buildTestBundle([]);

    const viewerTree = renderIntoDom(
      <MemoryRouter initialEntries={['/tree']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <TreePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(viewerTree.container.textContent).not.toContain('+ Add Person');
    viewerTree.unmount();

    const editorTree = renderIntoDom(
      <MemoryRouter initialEntries={['/tree']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={bundle}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'editor',
            displayName: 'Morgan Reid',
          }}
        >
          <TreePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const addPersonBtn = [...editorTree.container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === '+ Add Person'
    );
    expect(addPersonBtn).not.toBeNull();

    act(() => {
      addPersonBtn?.click();
    });
    expect(
      await waitForLazySelector(editorTree.container, 'dialog[aria-label="Add to the Family Archive"]')
    ).not.toBeNull();

    editorTree.unmount();
  });

  it('auto-hides the mobile top bar on downward scroll, glides back on upward scroll, guards bottom bounce and open menus, and stays fixed on desktop', () => {
    const bundle = buildTestBundle([]);
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    const originalScrollY = window.scrollY;
    const originalScrollHeight = document.documentElement.scrollHeight;
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });

    const setViewport = (width: number, scrollY: number, scrollHeight = 2800, innerHeight = 800): void => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: innerHeight });
      Object.defineProperty(window, 'scrollY', { configurable: true, value: scrollY });
      Object.defineProperty(document.documentElement, 'scrollHeight', {
        configurable: true,
        value: scrollHeight,
      });
    };

    setViewport(390, 0);

    const { container, unmount } = renderIntoDom(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );

    try {
      const header = container.querySelector('header') as HTMLElement;
      expect(header).not.toBeNull();
      expect(header.getAttribute('data-hidden')).toBe('false');
      expect(document.documentElement.style.getPropertyValue('--topbar-visible-offset')).toBe(
        'var(--topbar-height)'
      );

      // Scroll down past threshold -> hides mobile top bar and frees sticky offset to 0px
      setViewport(390, 180);
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(header.getAttribute('data-hidden')).toBe('true');
      expect(document.documentElement.dataset['topbarHidden']).toBe('true');
      expect(document.documentElement.style.getPropertyValue('--topbar-visible-offset')).toBe('0px');

      // Bottom rubber-band bounce near maxScrollY (2000) does not accidentally reveal the top bar
      setViewport(390, 1995);
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      setViewport(390, 1986);
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(header.getAttribute('data-hidden')).toBe('true');

      // Deliberate upward scroll reveals the top bar smoothly
      setViewport(390, 1500);
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      setViewport(390, 1480);
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(header.getAttribute('data-hidden')).toBe('false');
      expect(document.documentElement.dataset['topbarHidden']).toBe('false');
      expect(document.documentElement.style.getPropertyValue('--topbar-visible-offset')).toBe(
        'var(--topbar-height)'
      );

      // Hide again, then open mobile menu -> top bar immediately stays visible
      setViewport(390, 1560);
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(header.getAttribute('data-hidden')).toBe('true');

      const menuBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Archive menu"]');
      expect(menuBtn).not.toBeNull();
      act(() => {
        menuBtn?.click();
      });
      expect(header.getAttribute('data-hidden')).toBe('false');
      // On mobile viewport, menu renders outside <header> so scrim dims Row 2 while menu sits above it
      expect(header.querySelector('.topbar-account-menu')).toBeNull();
      expect(container.querySelector('.topbar-account-menu')).not.toBeNull();

      // Closing the mobile menu via pointer/click must not keep headerFocused stuck true
      act(() => {
        menuBtn?.focus();
        menuBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      });
      setViewport(390, 1620);
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(header.getAttribute('data-hidden')).toBe('true');

      // Opening and closing an external modal/lightbox cleanly re-arms downward auto-hide
      const lightbox = document.createElement('dialog');
      lightbox.setAttribute('open', '');
      document.body.append(lightbox);
      try {
        setViewport(390, 1500);
        act(() => {
          window.dispatchEvent(new Event('scroll'));
        });
      } finally {
        lightbox.remove();
      }
      setViewport(390, 1560);
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(header.getAttribute('data-hidden')).toBe('true');

      // When a DirectoryJumpStrip sentinel is still below viewport top (> 0), keep topbar visible to prevent a blank gap
      const sentinel = document.createElement('div');
      sentinel.dataset['jumpStripSentinel'] = 'true';
      let sentinelTop = 45;
      vi.spyOn(sentinel, 'getBoundingClientRect').mockImplementation(() => ({
        top: sentinelTop,
        left: 0,
        right: 390,
        bottom: sentinelTop,
        width: 390,
        height: 0,
        x: 0,
        y: sentinelTop,
        toJSON: () => ({}),
      }));
      document.body.append(sentinel);
      try {
        setViewport(390, 190);
        act(() => {
          window.dispatchEvent(new Event('scroll'));
        });
        expect(header.getAttribute('data-hidden')).toBe('false');

        // Once sentinel clears viewport top (<= 0) and user scrolls down, top bar hides cleanly
        sentinelTop = -10;
        setViewport(390, 245);
        act(() => {
          window.dispatchEvent(new Event('scroll'));
        });
        sentinelTop = -35;
        setViewport(390, 270);
        act(() => {
          window.dispatchEvent(new Event('scroll'));
        });
        expect(header.getAttribute('data-hidden')).toBe('true');
      } finally {
        sentinel.remove();
      }

      // Desktop viewport (> 1023px) never hides the top bar on scroll down
      setViewport(1280, 1700);
      act(() => {
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('scroll'));
      });
      expect(header.getAttribute('data-hidden')).toBe('false');
    } finally {
      unmount();
      rafSpy.mockRestore();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
      Object.defineProperty(window, 'scrollY', {
        configurable: true,
        writable: true,
        value: originalScrollY,
      });
      Object.defineProperty(document.documentElement, 'scrollHeight', {
        configurable: true,
        value: originalScrollHeight,
      });
      document.documentElement.style.removeProperty('--topbar-height');
      document.documentElement.style.removeProperty('--topbar-visible-offset');
      delete document.documentElement.dataset['topbarHidden'];
    }
  });

  it('renders Family & Residences disclosure with count summary, collapses by default on mobile and desktop, and omits when empty for viewers', () => {
    const { bundle } = compileArchive({
      siteConfig,
      mode: 'public',
      places: [
        {
          id: 'pl_oxford',
          slug: 'oxford-ma',
          name: 'Oxford',
          full_name: 'Oxford, Worcester County, Massachusetts, USA',
          place_type: 'town',
          parent_id: null,
          lat: 42.116,
          lng: -71.864,
        },
      ],
      people: [
        {
          id: 'p_clara',
          slug: 'clara-barton',
          full_name: 'Clara Barton',
          given_name: 'Clara',
          surname: 'Barton',
          alt_names: ['Clarissa Harlowe Barton'],
          sex: 'F',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1821-12-25',
          death_edtf: '1912-04-12',
          portrait_url: null,
        },
        {
          id: 'p_stephen',
          slug: 'stephen-barton',
          full_name: 'Stephen Barton',
          given_name: 'Stephen',
          surname: 'Barton',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1774-08-18',
          death_edtf: '1862-03-21',
          portrait_url: null,
        },
        {
          id: 'p_solo',
          slug: 'solo-witness',
          full_name: 'Solo Witness',
          given_name: 'Solo',
          surname: 'Witness',
          alt_names: ['S. Witness'],
          sex: 'U',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1800',
          death_edtf: '1870',
          portrait_url: null,
        },
      ],
      events: [
        {
          id: 'ev_clara_res',
          title: 'Oxford Homestead',
          summary: 'Resided in Oxford.',
          event_kind: 'residence_anchor',
          scope: 'family',
          edtf_date: '1830/1840',
          place_id: 'pl_oxford',
          participants: [{ person_id: 'p_clara', role: 'resident' }],
          sources: [],
        },
      ],
      sources: [],
      kinship: [{ from: 'p_stephen', to: 'p_clara', relation: 'parent' }],
      narratives: [],
    });

    const originalMatchMedia = window.matchMedia;
    let matchesCompact = true;
    const listeners = new Set<(ev: MediaQueryListEvent) => void>();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: matchesCompact,
        media: query,
        onchange: null,
        addEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          listeners.add(cb);
        },
        removeEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          listeners.delete(cb);
        },
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => true,
      })),
    });

    try {
      // Mobile viewport: defaults collapsed with concise singular/plural summary and alt_names inside disclosure
      const mobileView = renderIntoDom(
        <MemoryRouter initialEntries={['/person/clara-barton']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );

      const toggle = mobileView.container.querySelector<HTMLButtonElement>(
        '.person-family-disclosure-toggle'
      );
      expect(toggle).not.toBeNull();
      expect(toggle?.getAttribute('aria-expanded')).toBe('false');
      expect(toggle?.textContent).toContain('Family & Residences');
      expect(toggle?.textContent).toContain('1 relative · 1 place');
      const disclosureContent = toggle?.querySelector(':scope > .person-family-disclosure-content');
      const disclosureChevron = toggle?.querySelector(':scope > .person-family-disclosure-chevron');
      expect(disclosureContent).not.toBeNull();
      expect(disclosureContent?.querySelector('.person-family-disclosure-title')?.textContent).toBe(
        'Family & Residences'
      );
      expect(disclosureContent?.querySelector('.person-family-disclosure-meta')?.textContent).toContain(
        '1 relative · 1 place'
      );
      expect(disclosureChevron).not.toBeNull();
      expect(disclosureContent?.querySelector('.person-family-disclosure-chevron')).toBeNull();

      const panelId = toggle?.getAttribute('aria-controls');
      const panel = panelId ? mobileView.container.querySelector(`#${CSS.escape(panelId)}`) : null;
      expect(panel?.className).toContain('is-collapsed-screen');
      expect(panel?.className).toContain('has-two-columns');
      expect(panel?.textContent).toContain('Clarissa Harlowe Barton');
      expect(panel?.querySelector('[aria-label="Immediate family connections"]')).not.toBeNull();
      expect(panel?.querySelector('[aria-label="Documented residence spans"]')).not.toBeNull();

      // Clicking toggle expands disclosure
      act(() => {
        toggle?.click();
      });
      expect(toggle?.getAttribute('aria-expanded')).toBe('true');
      expect(panel?.className).not.toContain('is-collapsed-screen');

      // Media query change to desktop updates viewport state cleanly
      matchesCompact = false;
      act(() => {
        for (const cb of listeners) {
          cb({ matches: false } as MediaQueryListEvent);
        }
      });
      mobileView.unmount();

      // Desktop viewport: also defaults collapsed and omits zero-count category ("places") for Stephen
      const desktopView = renderIntoDom(
        <MemoryRouter initialEntries={['/person/stephen-barton']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );

      const desktopToggle = desktopView.container.querySelector<HTMLButtonElement>(
        '.person-family-disclosure-toggle'
      );
      expect(desktopToggle?.getAttribute('aria-expanded')).toBe('false');
      expect(desktopToggle?.textContent).toContain('1 relative');
      expect(desktopToggle?.textContent).not.toContain('place');
      act(() => {
        desktopToggle?.click();
      });
      expect(desktopToggle?.getAttribute('aria-expanded')).toBe('true');
      desktopView.unmount();

      // Viewer with 0 relatives and 0 residences omits disclosure entirely while keeping alt_names
      const emptyView = renderIntoDom(
        <MemoryRouter initialEntries={['/person/solo-witness']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
      expect(emptyView.container.querySelector('.person-family-disclosure')).toBeNull();
      expect(emptyView.container.textContent).toContain('S. Witness');
      emptyView.unmount();
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it('suppresses living-person names and shows privacy cue when sharing from PersonPage or ExplorerTopBar on private archives', async () => {
    const { bundle: privateBundle } = compileArchive({
      siteConfig,
      mode: 'private',
      people: [
        {
          id: 'p_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'U',
          is_living: true,
          lineage_group: 'branch_member',
          birth_edtf: '1992-05-10',
          death_edtf: '',
          portrait_url: null,
        },
        {
          id: 'p_alex',
          slug: 'josé-garcia',
          full_name: 'José Garcia',
          given_name: 'José',
          surname: 'Garcia',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1880-01-01',
          death_edtf: '1955-06-15',
          portrait_url: null,
        },
      ],
      places: [
        {
          id: 'pl_oxford',
          slug: 'oxford-ma',
          full_name: 'Oxford, Massachusetts',
          name: 'Oxford',
          place_type: 'town',
          parent_id: null,
          lat: 42.1168,
          lng: -71.8648,
        },
      ],
      events: [],
      sources: [],
      kinship: [],
    });

    const peopleBySlug = new Map(privateBundle.people.map((p) => [p.slug, p]));
    const placesBySlug = new Map(privateBundle.places.map((p) => [p.slug, p]));

    expect(
      resolveSharePageContext('archive', '/person/sidney-jones', '', peopleBySlug, placesBySlug)
    ).toEqual({
      targetPath: '/',
      isLiving: false,
    });
    expect(
      resolveSharePageContext('page', '/person/sidney-jones', '?tab=timeline', peopleBySlug, placesBySlug)
    ).toEqual({
      targetPath: '/person/sidney-jones?tab=timeline',
      pageTitle: 'Sidney Jones',
      shareKind: 'person',
      isLiving: true,
    });
    expect(
      resolveSharePageContext('page', '/person/jos%C3%A9-garcia', '', peopleBySlug, placesBySlug)
    ).toEqual({
      targetPath: '/person/jos%C3%A9-garcia',
      pageTitle: 'José Garcia',
      shareKind: 'person',
      isLiving: false,
    });
    expect(resolveSharePageContext('page', '/place/oxford-ma', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/place/oxford-ma',
      pageTitle: 'Oxford, Massachusetts',
      shareKind: 'place',
      isLiving: false,
    });
    expect(resolveSharePageContext('page', '/person/%E0%A4%A', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/person/%E0%A4%A',
      isLiving: false,
    });
    expect(resolveSharePageContext('page', '/place/%E0%A4%A', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/place/%E0%A4%A',
      isLiving: false,
    });
    expect(resolveSharePageContext('page', '/person/unknown-slug', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/person/unknown-slug',
      isLiving: false,
    });
    expect(resolveSharePageContext('page', '/place/unknown-place', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/place/unknown-place',
      isLiving: false,
    });
    expect(resolveSharePageContext('page', '/tree', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/tree',
      shareKind: 'tree',
      isLiving: false,
    });
    expect(resolveSharePageContext('page', '/map', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/map',
      shareKind: 'map',
      isLiving: false,
    });
    expect(resolveSharePageContext('page', '/books', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/books',
      pageTitle: 'Family Book',
      shareKind: 'book',
      isLiving: false,
    });
    expect(resolveSharePageContext('page', '/books/', '?format=epub', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/books/?format=epub',
      pageTitle: 'Family Book',
      shareKind: 'book',
      isLiving: false,
    });
    expect(resolveSharePageContext('page', '/podcast', '', peopleBySlug, placesBySlug)).toEqual({
      targetPath: '/podcast',
      pageTitle: 'Family Podcast',
      shareKind: 'podcast',
      isLiving: false,
    });
    expect(
      resolveSharePageContext('page', '/podcast/', '?kind=biography', peopleBySlug, placesBySlug)
    ).toEqual({
      targetPath: '/podcast/?kind=biography',
      pageTitle: 'Family Podcast',
      shareKind: 'podcast',
      isLiving: false,
    });

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite: async ({ next } = {}) => ({
        invite: {
          token: 'inv_living_1',
          label: 'Shared by Alex',
          created_by: 'alex@example.com',
          created_at: '2026-11-29T00:00:00Z',
          expires_at: '2026-12-29T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: 'https://archive.example.com/invite/inv_living_1',
        share_url: `https://archive.example.com/invite/inv_living_1?next=${encodeURIComponent(next ?? '/')}`,
        reused: false,
      }),
    };

    const editorSession = {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'alex@example.com',
      displayName: 'Alex Garcia',
      role: 'editor' as const,
    };

    // 1. Sharing a living person from PersonPage ExplorerTopBar suppresses full_name and displays privacy cue (no duplicate Person header Share button)
    const personView = renderIntoDom(
      <MemoryRouter initialEntries={['/person/sidney-jones']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={privateBundle}
          dataSource={dataSource}
          session={editorSession}
        >
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      expect(personView.container.querySelector('[data-testid="share-page-btn"]')).toBeNull();
      const topBarShareBtn = personView.container.querySelector<HTMLButtonElement>(
        '[data-testid="topbar-share-desktop-btn"]'
      );
      expect(topBarShareBtn).not.toBeNull();
      expect(topBarShareBtn?.getAttribute('aria-label')).toBe('Share this page');

      await act(async () => {
        topBarShareBtn?.click();
        await Promise.resolve();
      });
      const modal = await waitForLazySelector(document.body, '[data-testid="share-invite-modal"]');
      await act(async () => {
        await Promise.resolve();
      });
      expect(modal).not.toBeNull();
      expect(modal?.textContent).toContain('Share this page');
      expect(modal?.textContent).not.toContain('Sidney Jones');
      expect(modal?.textContent).toContain(
        'Grants access to the full private archive, including living family records. Share only with trusted relatives.'
      );
    } finally {
      personView.unmount();
    }

    // 2. Sharing a living person from ExplorerTopBar suppresses full_name and displays privacy cue
    const topBarLivingView = renderIntoDom(
      <MemoryRouter initialEntries={['/person/sidney-jones']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={privateBundle}
          dataSource={dataSource}
          session={editorSession}
        >
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      await act(async () => {
        await Promise.resolve();
      });
      const topBarShareBtn = topBarLivingView.container.querySelector<HTMLButtonElement>(
        '[data-testid="topbar-share-btn"]'
      );
      expect(topBarShareBtn).not.toBeNull();
      await act(async () => {
        topBarShareBtn?.click();
        await Promise.resolve();
      });
      const modal = await waitForLazySelector(document.body, '[data-testid="share-invite-modal"]');
      await act(async () => {
        await Promise.resolve();
      });
      expect(modal).not.toBeNull();
      expect(modal?.textContent).toContain('Share this page');
      expect(modal?.textContent).not.toContain('Sidney Jones');
      expect(modal?.textContent).toContain(
        'Grants access to the full private archive, including living family records. Share only with trusted relatives.'
      );
    } finally {
      topBarLivingView.unmount();
    }

    // 3. Sharing a place from ExplorerTopBar keeps titled copy and still warns that Guest Pass links open the full private archive
    const topBarPlaceView = renderIntoDom(
      <MemoryRouter initialEntries={['/place/oxford-ma']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={privateBundle}
          dataSource={dataSource}
          session={editorSession}
        >
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      await act(async () => {
        await Promise.resolve();
      });
      const topBarShareBtn = topBarPlaceView.container.querySelector<HTMLButtonElement>(
        '[data-testid="topbar-share-btn"]'
      );
      await act(async () => {
        topBarShareBtn?.click();
        await Promise.resolve();
      });
      const modal = await waitForLazySelector(document.body, '[data-testid="share-invite-modal"]');
      await act(async () => {
        await Promise.resolve();
      });
      expect(modal).not.toBeNull();
      expect(modal?.querySelector('h2')?.textContent).toBe('Share place');
      expect(modal?.querySelector('[data-testid="share-modal-subject"]')?.textContent).toBe(
        'Oxford, Massachusetts'
      );
      expect(modal?.textContent).toContain(
        'Grants access to the full private archive, including living family records. Share only with trusted relatives.'
      );
    } finally {
      topBarPlaceView.unmount();
    }
  });

  it('traps focus in mobile drawer dialog, avoids focus bounce on outside dismiss, and preserves header trigger focus on Escape', async () => {
    const bundle = buildTestBundle([]);
    const originalInnerWidth = window.innerWidth;

    const setWidth = (width: number): void => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    };

    // 1. Mobile viewport drawer has <dialog open aria-modal="true">, traps Tab/Shift+Tab, restores focus on Escape, and does NOT bounce on scrim dismiss
    setWidth(390);
    const mobileView = renderIntoDom(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <ExplorerTopBar />
          <main id="main-content">
            <button type="button" data-testid="behind-scrim-btn">
              Behind scrim
            </button>
          </main>
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      const menuBtn = mobileView.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Archive menu"]'
      );
      const behindBtn = mobileView.container.querySelector<HTMLButtonElement>(
        '[data-testid="behind-scrim-btn"]'
      );
      expect(menuBtn).not.toBeNull();
      expect(behindBtn).not.toBeNull();

      act(() => {
        document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        menuBtn?.focus();
        menuBtn?.click();
      });

      const drawer = mobileView.container.querySelector<HTMLElement>('.topbar-account-menu');
      expect(drawer).not.toBeNull();
      expect(drawer?.tagName).toBe('DIALOG');
      expect(drawer?.hasAttribute('open')).toBe(true);
      expect(drawer?.getAttribute('aria-modal')).toBe('true');
      expect(drawer?.getAttribute('aria-label')).toBe('Archive menu');

      const focusables = [
        ...(drawer?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
        ) ?? []),
      ].filter((el) => {
        const cs = window.getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden';
      });
      expect(focusables.length).toBeGreaterThan(1);
      const first = focusables[0];
      const last = focusables.at(-1);
      expect(document.activeElement).toBe(first);

      // Shift+Tab from first wraps to last without leaking to behind-scrim button
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
      });
      expect(document.activeElement).toBe(last);
      expect(document.activeElement).not.toBe(behindBtn);

      // Tab from last wraps to first
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      });
      expect(document.activeElement).toBe(first);

      // Escape closes and restores focus to trigger
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(mobileView.container.querySelector('.topbar-account-menu')).toBeNull();
      expect(document.activeElement).toBe(menuBtn);

      // Re-open and dismiss via scrim click -> must NOT bounce focus back onto trigger
      act(() => {
        document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        menuBtn?.focus();
        menuBtn?.click();
      });
      const scrim = mobileView.container.querySelector<HTMLDivElement>('[data-testid="mobile-menu-scrim"]');
      expect(scrim).not.toBeNull();
      act(() => {
        document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        scrim?.click();
      });
      expect(mobileView.container.querySelector('.topbar-account-menu')).toBeNull();
      expect(document.activeElement).not.toBe(menuBtn);
    } finally {
      mobileView.unmount();
    }

    // 2. Desktop overlays preserve focus on header trigger after Escape
    setWidth(1280);
    const desktopView = renderIntoDom(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={bundle}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'steward@example.org',
            role: 'admin',
            displayName: 'Archive Steward',
          }}
          capabilities={{
            canEdit: true,
            canUploadMedia: true,
            hasRevisionHistory: true,
            hasTalk: true,
            canManageSite: true,
          }}
        >
          <ExplorerTopBar />
          <GlobalSearchModal />
          <SourceReaderDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      // Desktop account/archive disclosure remains <nav> without modal dialog attributes
      const desktopMenuBtn = desktopView.container.querySelector<HTMLButtonElement>(
        'button[aria-label^="Account menu"], button[aria-label="Archive menu"]'
      );
      act(() => {
        desktopMenuBtn?.click();
      });
      const desktopMenu = desktopView.container.querySelector<HTMLElement>('.topbar-account-menu');
      expect(desktopMenu?.tagName).toBe('NAV');
      expect(desktopMenu?.getAttribute('role')).toBeNull();
      expect(desktopMenu?.getAttribute('aria-modal')).toBeNull();
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });

      const searchBtn = desktopView.container.querySelector<HTMLButtonElement>('button.nav-search-btn');
      expect(searchBtn).not.toBeNull();
      act(() => {
        document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        searchBtn?.focus();
        searchBtn?.click();
      });
      expect(document.querySelector('dialog[open]')).not.toBeNull();
      // Typing k/K///? in inputs must not flip keyboard-nav mode on window
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'K', bubbles: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
      });
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(document.querySelector('dialog[open]')).toBeNull();
      expect(document.activeElement).toBe(searchBtn);

      const shareBtn = desktopView.container.querySelector<HTMLButtonElement>(
        '[data-testid="topbar-share-btn"]'
      );
      expect(shareBtn).not.toBeNull();
      await act(async () => {
        document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        shareBtn?.focus();
        shareBtn?.click();
        await Promise.resolve();
      });
      await waitForLazySelector(document.body, '[data-testid="share-invite-modal"]');
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(document.querySelector('[data-testid="share-invite-modal"]')).toBeNull();
      expect(document.activeElement).toBe(shareBtn);

      const desktopSourcesBtn = [
        ...desktopView.container.querySelectorAll<HTMLButtonElement>('header button'),
      ].find((btn) => btn.textContent?.trim() === KINLOOM_VOCABULARY.nav.sources);
      expect(desktopSourcesBtn).toBeUndefined();
    } finally {
      desktopView.unmount();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
    }
  });

  it('resolves /kinship share pair title and enforces living-person privacy in resolveSharePageContext', () => {
    const { bundle: kinshipBundle } = compileArchive({
      siteConfig,
      mode: 'private',
      people: [
        {
          id: 'per_elias',
          slug: 'elias-alder',
          full_name: 'Elias Alder',
          given_name: 'Elias',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1840',
          death_edtf: '1902',
          portrait_url: null,
        },
        {
          id: 'per_clara',
          slug: 'clara-mercer',
          full_name: 'Clara Mercer',
          given_name: 'Clara',
          surname: 'Mercer',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1844',
          death_edtf: '1910',
          portrait_url: null,
        },
        {
          id: 'per_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'X',
          is_living: true,
          lineage_group: 'descendant',
          birth_edtf: '1988',
          death_edtf: '',
          portrait_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [],
    });
    const peopleBySlug = new Map<string, Person>(kinshipBundle.people.map((p) => [p.slug, p]));
    const peopleById = new Map<string, Person>(kinshipBundle.people.map((p) => [p.id, p]));
    const placesBySlug = new Map<string, Place>();

    const deceasedPair = resolveSharePageContext(
      'page',
      '/kinship',
      '?from=elias-alder&to=clara-mercer',
      peopleBySlug,
      placesBySlug,
      peopleById
    );
    expect(deceasedPair.isLiving).toBe(false);
    expect(deceasedPair.shareKind).toBe('kinship');
    expect(deceasedPair.pageTitle).toBe('Elias Alder & Clara Mercer');

    const livingPair = resolveSharePageContext(
      'page',
      '/kinship',
      '?from=elias-alder&to=sidney-jones',
      peopleBySlug,
      placesBySlug,
      peopleById
    );
    expect(livingPair.isLiving).toBe(true);
    expect(livingPair.pageTitle).toBe(KINLOOM_VOCABULARY.kinship.heading);
    expect(livingPair.pageTitle).not.toContain('Sidney');

    const byIdLivingPair = resolveSharePageContext(
      'page',
      '/kinship',
      '?from=per_elias&to=per_sidney',
      peopleBySlug,
      placesBySlug,
      peopleById
    );
    expect(byIdLivingPair.isLiving).toBe(true);
    expect(byIdLivingPair.pageTitle).toBe(KINLOOM_VOCABULARY.kinship.heading);

    const { bundle: connectedBundle } = compileArchive({
      siteConfig,
      mode: 'private',
      people: [
        {
          id: 'per_elias',
          slug: 'elias-alder',
          full_name: 'Elias Alder',
          given_name: 'Elias',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1840',
          death_edtf: '1902',
          portrait_url: null,
        },
        {
          id: 'per_clara',
          slug: 'clara-mercer',
          full_name: 'Clara Mercer',
          given_name: 'Clara',
          surname: 'Mercer',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1865',
          death_edtf: '1930',
          portrait_url: null,
        },
        {
          id: 'per_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'X',
          is_living: true,
          lineage_group: 'descendant',
          birth_edtf: '1988',
          death_edtf: '',
          portrait_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [
        { from: 'per_elias', to: 'per_clara', relation: 'parent' },
        { from: 'per_clara', to: 'per_sidney', relation: 'parent' },
      ],
    });
    const connectedBySlug = new Map<string, Person>(connectedBundle.people.map((p) => [p.slug, p]));
    const connectedById = new Map<string, Person>(connectedBundle.people.map((p) => [p.id, p]));
    const connectedDeceased = resolveSharePageContext(
      'page',
      '/kinship',
      '?from=elias-alder&to=clara-mercer',
      connectedBySlug,
      placesBySlug,
      connectedById,
      connectedBundle
    );
    expect(connectedDeceased.isLiving).toBe(false);
    expect(connectedDeceased.shareKind).toBe('kinship');
    expect(connectedDeceased.pageTitle).toBe('Elias Alder & Clara Mercer (Parent)');

    const connectedLiving = resolveSharePageContext(
      'page',
      '/kinship',
      '?from=elias-alder&to=sidney-jones',
      connectedBySlug,
      placesBySlug,
      connectedById,
      connectedBundle
    );
    expect(connectedLiving.isLiving).toBe(true);
    expect(connectedLiving.pageTitle).toBe(KINLOOM_VOCABULARY.kinship.heading);
    expect(connectedLiving.pageTitle).not.toContain('Sidney');

    // /tree Fan Chart share context: deceased anchor, legacy view=fan, default focal person, and living guards
    const deceasedFan = resolveSharePageContext(
      'page',
      '/tree',
      '?surface=fan&anchor=elias-alder',
      connectedBySlug,
      placesBySlug,
      connectedById,
      connectedBundle
    );
    expect(deceasedFan).toEqual({
      targetPath: '/tree?surface=fan&anchor=elias-alder',
      pageTitle: 'Elias Alder — Ancestor Fan Chart',
      shareKind: 'fan',
      isLiving: false,
    });

    const legacyFan = resolveSharePageContext(
      'page',
      '/tree',
      '?view=fan&anchor=elias-alder',
      connectedBySlug,
      placesBySlug,
      connectedById,
      connectedBundle
    );
    expect(legacyFan.isLiving).toBe(false);
    expect(legacyFan.shareKind).toBe('fan');
    expect(legacyFan.pageTitle).toBe('Elias Alder — Ancestor Fan Chart');

    const livingFan = resolveSharePageContext(
      'page',
      '/tree',
      '?surface=fan&anchor=sidney-jones',
      connectedBySlug,
      placesBySlug,
      connectedById,
      connectedBundle
    );
    expect(livingFan.isLiving).toBe(true);
    expect(livingFan.shareKind).toBe('fan');
    expect(livingFan.pageTitle).toBe(KINLOOM_VOCABULARY.tree.fanPageTitleSuffix);
    expect(livingFan.pageTitle).not.toContain('Sidney');

    // When anchor and focus are omitted, resolveDefaultFanFocalPerson picks Sidney (living) and redacts cleanly
    const defaultLivingFan = resolveSharePageContext(
      'page',
      '/tree',
      '?surface=fan',
      connectedBySlug,
      placesBySlug,
      connectedById,
      connectedBundle
    );
    expect(defaultLivingFan).toEqual({
      targetPath: '/tree?surface=fan',
      pageTitle: KINLOOM_VOCABULARY.tree.fanPageTitleSuffix,
      shareKind: 'fan',
      isLiving: true,
    });

    // When anchor and focus are omitted and the default focal person is deceased, include their name with em-dash
    const { bundle: deceasedFanBundle } = compileArchive({
      siteConfig,
      mode: 'public',
      people: [
        {
          id: 'per_elias',
          slug: 'elias-alder',
          full_name: 'Elias Alder',
          given_name: 'Elias',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1840',
          death_edtf: '1902',
          portrait_url: null,
        },
        {
          id: 'per_clara',
          slug: 'clara-mercer',
          full_name: 'Clara Mercer',
          given_name: 'Clara',
          surname: 'Mercer',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'descendant',
          birth_edtf: '1865',
          death_edtf: '1930',
          portrait_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [{ from: 'per_elias', to: 'per_clara', relation: 'parent' }],
    });
    const deceasedBySlug = new Map<string, Person>(deceasedFanBundle.people.map((p) => [p.slug, p]));
    const deceasedById = new Map<string, Person>(deceasedFanBundle.people.map((p) => [p.id, p]));
    const defaultDeceasedFan = resolveSharePageContext(
      'page',
      '/tree',
      '?surface=fan',
      deceasedBySlug,
      placesBySlug,
      deceasedById,
      deceasedFanBundle
    );
    expect(defaultDeceasedFan).toEqual({
      targetPath: '/tree?surface=fan',
      pageTitle: 'Clara Mercer — Ancestor Fan Chart',
      shareKind: 'fan',
      isLiving: false,
    });

    // When bundle is missing on a fan route without anchor/focus, fall back cleanly to fanPageTitleSuffix
    const missingBundleFan = resolveSharePageContext(
      'page',
      '/tree',
      '?surface=fan',
      deceasedBySlug,
      placesBySlug,
      deceasedById,
      null
    );
    expect(missingBundleFan).toEqual({
      targetPath: '/tree?surface=fan',
      pageTitle: KINLOOM_VOCABULARY.tree.fanPageTitleSuffix,
      shareKind: 'fan',
      isLiving: false,
    });

    const deceasedFocusTree = resolveSharePageContext(
      'page',
      '/tree',
      '?focus=elias-alder',
      connectedBySlug,
      placesBySlug,
      connectedById,
      connectedBundle
    );
    expect(deceasedFocusTree).toEqual({
      targetPath: '/tree?focus=elias-alder',
      pageTitle: 'Elias Alder — Family Tree',
      shareKind: 'tree',
      isLiving: false,
    });

    const livingFocusTree = resolveSharePageContext(
      'page',
      '/tree',
      '?focus=sidney-jones',
      connectedBySlug,
      placesBySlug,
      connectedById,
      connectedBundle
    );
    expect(livingFocusTree.isLiving).toBe(true);
    expect(livingFocusTree.shareKind).toBe('tree');
    expect(livingFocusTree.pageTitle).toBeUndefined();
  });

  it('derives ExplorerTopBar share button label from archive privacy and invite capability', async () => {
    const { bundle: publicBundle } = compileArchive({
      siteConfig,
      mode: 'public',
      people: [],
      places: [],
      events: [],
      sources: [],
      kinship: [],
    });
    const { bundle: privateBundle } = compileArchive({
      siteConfig,
      mode: 'private',
      people: [],
      places: [],
      events: [],
      sources: [],
      kinship: [],
    });
    const publicDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: publicBundle, etag: '"pub"', notModified: false }),
      loadReadings: async () => null,
    };
    const privateInviteDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: '"priv"', notModified: false }),
      loadReadings: async () => null,
      getOrCreatePersonalShareInvite: async ({ next } = {}) => ({
        invite: {
          token: 'inv_topbar_1',
          label: 'Shared by Alex',
          created_by: 'alex@example.com',
          created_at: '2026-11-29T00:00:00Z',
          expires_at: '2026-12-29T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: 'https://archive.example.com/invite/inv_topbar_1',
        share_url: `https://archive.example.com/invite/inv_topbar_1?next=${encodeURIComponent(next ?? '/')}`,
        reused: false,
      }),
    };
    const editorSession = {
      authenticated: true,
      principal_kind: 'user' as const,
      role: 'editor' as const,
      email: 'alex@example.com',
      displayName: 'Alex Garcia',
    };

    // 1. Public archive on home route shows "Share archive"
    const publicHomeView = renderIntoDom(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={publicBundle}
          dataSource={publicDataSource}
          capabilities={{
            canEdit: false,
            canUploadMedia: false,
            hasRevisionHistory: false,
            hasTalk: false,
            canManageSite: false,
            canCreateInvites: false,
          }}
        >
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      const btn = publicHomeView.container.querySelector<HTMLButtonElement>(
        '[data-testid="topbar-share-desktop-btn"]'
      );
      expect(btn?.getAttribute('aria-label')).toBe('Share archive');
      expect(btn?.getAttribute('title')).toBe('Share archive');
    } finally {
      publicHomeView.unmount();
    }

    // 2. Public archive on subpage shows "Share this page"
    const publicSubpageView = renderIntoDom(
      <MemoryRouter initialEntries={['/tree']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={publicBundle}
          dataSource={publicDataSource}
          capabilities={{
            canEdit: false,
            canUploadMedia: false,
            hasRevisionHistory: false,
            hasTalk: false,
            canManageSite: false,
            canCreateInvites: false,
          }}
        >
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      const btn = publicSubpageView.container.querySelector<HTMLButtonElement>(
        '[data-testid="topbar-share-desktop-btn"]'
      );
      expect(btn?.getAttribute('aria-label')).toBe('Share this page');
      expect(btn?.getAttribute('title')).toBe('Share this page');
    } finally {
      publicSubpageView.unmount();
    }

    // 3. Private archive on home with invite capability retains "Invite family"
    const privateInviteView = renderIntoDom(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={privateBundle}
          dataSource={privateInviteDataSource}
          session={editorSession}
          capabilities={{
            canEdit: true,
            canUploadMedia: true,
            hasRevisionHistory: true,
            hasTalk: true,
            canManageSite: false,
            canCreateInvites: true,
          }}
        >
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      const btn = privateInviteView.container.querySelector<HTMLButtonElement>(
        '[data-testid="topbar-share-desktop-btn"]'
      );
      expect(btn?.getAttribute('aria-label')).toBe('Invite family');
      expect(btn?.getAttribute('title')).toBe('Invite family');
    } finally {
      privateInviteView.unmount();
    }

    // 4. Private archive on home without invite capability shows "Share archive"
    const privateNoInviteView = renderIntoDom(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={privateBundle}
          dataSource={privateInviteDataSource}
          session={{ ...editorSession, role: 'viewer' }}
          capabilities={{
            canEdit: false,
            canUploadMedia: false,
            hasRevisionHistory: true,
            hasTalk: true,
            canManageSite: false,
            canCreateInvites: false,
          }}
        >
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      const btn = privateNoInviteView.container.querySelector<HTMLButtonElement>(
        '[data-testid="topbar-share-desktop-btn"]'
      );
      expect(btn?.getAttribute('aria-label')).toBe('Share archive');
      expect(btn?.getAttribute('title')).toBe('Share archive');
    } finally {
      privateNoInviteView.unmount();
    }
  });

  it('pins mobile/tablet topbar with position: fixed, opaque safe-area shield, and unconditional safe-area padding', () => {
    const bundle = buildTestBundle([]);
    const defaultView = renderIntoDom(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      expect(defaultView.container.querySelector('[data-testid="topbar-safe-area-shield"]')).not.toBeNull();
      expect(defaultView.container.querySelector('.topbar-spacer')).not.toBeNull();
    } finally {
      defaultView.unmount();
    }

    const canvasView = renderIntoDom(
      <MemoryRouter initialEntries={['/map']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <ExplorerTopBar canvasChromeCollapsible />
        </ArchiveProvider>
      </MemoryRouter>
    );
    try {
      expect(canvasView.container.querySelector('[data-testid="topbar-safe-area-shield"]')).not.toBeNull();
      expect(canvasView.container.querySelector('.topbar-spacer')).toBeNull();
    } finally {
      canvasView.unmount();
    }

    const here = dirname(fileURLToPath(import.meta.url));
    const topBarCss = readFileSync(resolve(here, 'ExplorerTopBar.module.css'), 'utf8');
    const baseCss = readFileSync(resolve(here, '../styles/base.css'), 'utf8');

    expect(baseCss).toContain('--safe-area-top: env(safe-area-inset-top, 0px);');
    expect(topBarCss).not.toMatch(/@media\s*\(\s*display-mode:\s*standalone\s*\)/);

    const shieldMatch = /\.topbar-safe-area-shield\s*\{([^}]*)\}/.exec(topBarCss);
    expect(shieldMatch).not.toBeNull();
    expect(shieldMatch![1]).toContain('position: fixed;');
    expect(shieldMatch![1]).toContain('var(--safe-area-top');
    expect(shieldMatch![1]).toContain('background: var(--surface-canvas);');
    expect(shieldMatch![1]).toContain('z-index: 41;');

    const mobileBlockStart = topBarCss.indexOf('@media (max-width: 1023px)');
    expect(mobileBlockStart).toBeGreaterThan(-1);
    const mobileBlock = topBarCss.slice(mobileBlockStart);
    const mobileTopBarMatch = /\.topbar\s*\{([^}]*)\}/.exec(mobileBlock);
    expect(mobileTopBarMatch).not.toBeNull();
    expect(mobileTopBarMatch![1]).toContain('position: fixed;');
    expect(mobileTopBarMatch![1]).toContain('var(--safe-area-top');

    const revealBtnMatch = /\.topbar-canvas-reveal-btn\s*\{([^}]*)\}/.exec(mobileBlock);
    expect(revealBtnMatch).not.toBeNull();
    expect(revealBtnMatch![1]).toContain('z-index: 42;');

    const narrowBlockStart = topBarCss.indexOf('@media (max-width: 420px)');
    expect(narrowBlockStart).toBeGreaterThan(-1);
    const narrowTopBarMatch = /\.topbar\s*\{([^}]*)\}/.exec(topBarCss.slice(narrowBlockStart));
    expect(narrowTopBarMatch).not.toBeNull();
    expect(narrowTopBarMatch![1]).toContain('var(--safe-area-top');
  });
});
