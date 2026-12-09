/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { KinloomApp } from '../KinloomApp.js';
import { resolveRouteDocumentTitle } from '../lib/routeDocumentTitle.js';
import { NotFoundPage } from '../pages/NotFoundPage.js';
import type { KinloomUiPlugin } from '../plugins/types.js';
import { ExplorerTopBar } from './ExplorerTopBar.js';
import { KinloomFooter } from './KinloomFooter.js';
import { resetScrollMemoryForTests, ScrollMemory } from './ScrollMemory.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Shell Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_SHELL_TEST',
  },
});

const { bundle: sampleBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'public',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const { bundle: richSampleBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'public',
  people: [
    {
      id: 'p_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'U',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'main',
      birth_edtf: '1850',
      death_edtf: '1920',
      portrait_url: null,
    },
  ],
  places: [
    {
      id: 'plc_harbor',
      slug: 'harbor-town',
      name: 'Harbor Town',
      full_name: 'Harbor Town, Maine, USA',
      place_type: 'town',
      parent_id: null,
      lat: 43.65,
      lng: -70.25,
    },
    {
      id: 'plc_short',
      slug: 'cove-landing',
      name: 'Cove Landing',
      full_name: '',
      place_type: 'town',
      parent_id: null,
      lat: 43.6,
      lng: -70.2,
    },
  ],
  events: [],
  sources: [],
  kinship: [],
});

let activeTestNavigate: ((path: string) => void) | null = null;

const TestNavigationBridge: React.FC = () => {
  const nav = useNavigate();
  useEffect(() => {
    activeTestNavigate = (path: string) => {
      void nav(path);
    };
    return () => {
      activeTestNavigate = null;
    };
  }, [nav]);
  return null;
};

const BlankPluginPage: React.FC = () => <main id="main-content">Plugin View</main>;

const TitledPluginPage: React.FC = () => {
  useEffect(() => {
    document.title = 'Custom Plugin — Alder Shell Archive';
  }, []);
  return <main id="main-content">Titled Plugin View</main>;
};

const RouteHarness: React.FC = () => {
  const navigate = useNavigate();
  return (
    <div>
      <ScrollMemory />
      <button type="button" data-testid="go-detail" onClick={() => navigate('/detail')}>
        Detail
      </button>
      <button
        type="button"
        data-testid="replace-query"
        onClick={() => navigate('/?filter=1850', { replace: true })}
      >
        Replace Query
      </button>
      <button type="button" data-testid="push-query" onClick={() => navigate('/?tab=stories')}>
        Push Query
      </button>
      <button type="button" data-testid="go-hash" onClick={() => navigate('/detail#bio-anchor')}>
        Hash Anchor
      </button>
      <button type="button" data-testid="go-back" onClick={() => navigate(-1)}>
        Back
      </button>
      <Routes>
        <Route path="/" element={<div>Index Route</div>} />
        <Route
          path="/detail"
          element={
            <div>
              Detail Route
              <section id="bio-anchor">Biography Anchor</section>
            </div>
          }
        />
        <Route path="/kinship" element={<KinloomFooter />} />
        <Route path="/evidence" element={<KinloomFooter />} />
      </Routes>
    </div>
  );
};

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
describe('ScrollMemory, KinloomFooter aria-current, ExplorerTopBar menu actions, and NotFoundPage polish', () => {
  const originalScrollTo = window.scrollTo;
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  let scrollYValue = 0;
  let clampMaxY = 2000;

  beforeEach(() => {
    resetScrollMemoryForTests();
    scrollYValue = 0;
    clampMaxY = 2000;
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => scrollYValue,
    });
    window.scrollTo = vi.fn((_x: number | ScrollToOptions, y?: number) => {
      if (typeof _x === 'number' && typeof y === 'number') {
        scrollYValue = Math.min(y, clampMaxY);
      }
    }) as typeof window.scrollTo;
  });

  afterEach(() => {
    window.scrollTo = originalScrollTo;
    Element.prototype.scrollIntoView = originalScrollIntoView;
    Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 0 });
    vi.restoreAllMocks();
  });

  it('restores exact POP scrollY, preserves scrollY on same-pathname REPLACE, and scrolls #hash targets on PUSH', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const scrollIntoViewSpy = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollIntoViewSpy,
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={sampleBundle}>
            <RouteHarness />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    // Same-pathname REPLACE (e.g. search/filter query update) preserves current scrollY instead of jumping to 0
    act(() => {
      scrollYValue = 340;
      window.dispatchEvent(new Event('scroll'));
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="replace-query"]')?.click();
    });
    expect(scrollYValue).toBe(340);

    // Same-pathname PUSH without #hash (e.g. in-page tab/scope switch) also preserves current scrollY
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="push-query"]')?.click();
    });
    expect(scrollYValue).toBe(340);

    // PUSH with #hash scrolls the matching anchor element into view
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="go-hash"]')?.click();
    });
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' });

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="go-back"]')?.click();
    });

    act(() => {
      scrollYValue = 420;
      window.dispatchEvent(new Event('scroll'));
    });

    act(() => {
      scrollYValue = 180;
      container.querySelector<HTMLButtonElement>('[data-testid="go-detail"]')?.click();
    });
    expect(scrollYValue).toBe(0);

    clampMaxY = 200;
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="go-back"]')?.click();
    });
    expect(scrollYValue).toBe(200);
    expect(rafCallbacks.length).toBeGreaterThan(0);

    clampMaxY = 2000;
    act(() => {
      const cb = rafCallbacks.pop();
      cb?.(16);
    });
    expect(scrollYValue).toBe(420);

    clampMaxY = 100;
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="go-detail"]')?.click();
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="go-back"]')?.click();
    });
    act(() => {
      scrollYValue = 90;
      window.dispatchEvent(new Event('scroll'));
    });
    expect(cancelRafSpy).toHaveBeenCalledTimes(1);

    act(() => {
      scrollYValue = 420;
      window.dispatchEvent(new Event('scroll'));
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="go-detail"]')?.click();
    });
    clampMaxY = 100;
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="go-back"]')?.click();
    });
    act(() => {
      root.unmount();
    });
    expect(cancelRafSpy).toHaveBeenCalledTimes(2);
    container.remove();
  });

  it('marks active /kinship and /evidence links with aria-current="page" in KinloomFooter and handles empty/custom/non-router credit', () => {
    const emptyCreditConfig: KinloomSiteConfig = {
      ...siteConfig,
      site: { ...siteConfig.site, footerCredit: '' },
    };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <ArchiveProvider siteConfig={emptyCreditConfig} initialBundle={sampleBundle}>
          <KinloomFooter />
        </ArchiveProvider>
      );
    });
    expect(container.textContent).toContain('Built with Kinloom');
    expect(container.querySelector('footer nav')).toBeNull();

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/kinship']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={sampleBundle}>
            <KinloomFooter />
            <Link to="/evidence" data-testid="to-evidence">
              Go Evidence
            </Link>
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    const kinshipLink = container.querySelector<HTMLAnchorElement>('footer a[href="/kinship"]');
    const evidenceLink = container.querySelector<HTMLAnchorElement>('footer a[href="/evidence"]');
    expect(kinshipLink?.getAttribute('aria-current')).toBe('page');
    expect(evidenceLink?.getAttribute('aria-current')).toBeNull();

    act(() => {
      container.querySelector<HTMLAnchorElement>('[data-testid="to-evidence"]')?.click();
    });
    expect(kinshipLink?.getAttribute('aria-current')).toBeNull();
    expect(evidenceLink?.getAttribute('aria-current')).toBe('page');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('exercises ExplorerTopBar account/more/public mobile disclosure actions and ArrowDown/ArrowUp keyboard cycling', async () => {
    const testPlugin: KinloomUiPlugin = {
      id: 'recipes-test',
      name: 'Recipes Test',
      routes: [
        {
          path: '/recipes',
          navLabel: 'Recipes',
          navIcon: '🍲',
          navMatchPrefix: '/recipes',
          component: () => <div>Recipes</div>,
        },
      ],
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/recipes']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={sampleBundle}
            plugins={[testPlugin]}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'admin@alder.test',
              displayName: 'Clara Admin',
              role: 'admin',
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
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    // Keyboard ArrowDown / ArrowUp / Escape in More menu
    const moreBtn = container.querySelector<HTMLButtonElement>('button[aria-label="More archive sections"]');
    act(() => {
      moreBtn?.click();
    });
    const moreKinship = container.querySelector<HTMLAnchorElement>(
      '[aria-label="More archive sections"] a[href="/kinship"]'
    );
    const moreRecipes = container.querySelector<HTMLAnchorElement>(
      '[aria-label="More archive sections"] a[href="/recipes"]'
    );
    expect(document.activeElement).toBe(moreKinship);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(moreRecipes);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(document.activeElement).toBe(moreKinship);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.activeElement).toBe(moreBtn);

    const openAccount = () => {
      const accountBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Account menu"]');
      act(() => {
        accountBtn?.click();
      });
    };

    // 1. Mobile plugin route item + ArrowDown focus cycling in Account menu
    openAccount();
    const inviteFamilyItem = container.querySelector<HTMLButtonElement>(
      '[data-testid="account-menu-invite-family"]'
    );
    expect(document.activeElement).toBe(inviteFamilyItem);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).not.toBe(inviteFamilyItem);

    const mobilePluginLink = container.querySelector<HTMLAnchorElement>('nav a[href="/recipes"]');
    expect(mobilePluginLink?.getAttribute('aria-current')).toBe('page');
    act(() => {
      mobilePluginLink?.click();
    });

    // 2. Mobile onboarding Guide & Tutorials actions
    openAccount();
    const guideItems = [
      ...container.querySelectorAll<HTMLButtonElement>('nav [aria-label="Guide and help"] button'),
    ];
    expect(guideItems.length).toBeGreaterThanOrEqual(4);
    act(() => {
      guideItems[0]?.click();
    });

    openAccount();
    const checklistBtn = [...container.querySelectorAll<HTMLButtonElement>('nav button')].find((b) =>
      b.textContent?.includes('Getting Started Checklist')
    );
    act(() => {
      checklistBtn?.click();
    });

    openAccount();
    const shortcutsBtn = [...container.querySelectorAll<HTMLButtonElement>('nav button')].find((b) =>
      b.textContent?.includes('Keyboard Shortcuts')
    );
    act(() => {
      shortcutsBtn?.click();
    });

    openAccount();
    const resetBtn = [...container.querySelectorAll<HTMLButtonElement>('nav button')].find((b) =>
      b.textContent?.includes('Reset Tutorial')
    );
    act(() => {
      resetBtn?.click();
    });

    // 3. Recent Changes, Site Settings, and Share This Page / Invite Family
    openAccount();
    act(() => {
      container.querySelector<HTMLAnchorElement>('nav a[href="/changes"]')?.click();
    });

    openAccount();
    act(() => {
      container.querySelector<HTMLAnchorElement>('nav a[href="/admin"]')?.click();
    });

    openAccount();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="account-menu-invite-family"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await waitForLazySelector(document.body, '[data-testid="share-invite-modal"]')).not.toBeNull();

    act(() => {
      root.unmount();
    });

    // 4. Public Archive menu exposes Share This Page trigger on subpages
    const pubRoot = createRoot(container);
    act(() => {
      pubRoot.render(
        <MemoryRouter initialEntries={['/person/clara-alder']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={sampleBundle}>
            <ExplorerTopBar />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Archive menu"]')?.click();
    });
    const pubShareBtn = container.querySelector<HTMLButtonElement>('[data-testid="archive-menu-share"]');
    expect(pubShareBtn?.textContent).toBe('Share This Page');
    await act(async () => {
      pubShareBtn?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await waitForLazySelector(document.body, '[data-testid="share-invite-modal"]')).not.toBeNull();

    act(() => {
      pubRoot.unmount();
    });
    container.remove();
  });

  it('sets dynamic document.title on NotFoundPage, middle-truncates long missing paths with full title tooltip, and opens instant search', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    const longMissingUrl =
      '/missing-folio-slug/abraham-lincoln-springfield-sangamon-county-1809?view=sources';

    act(() => {
      root.render(
        <KinloomApp siteConfig={siteConfig} initialBundle={sampleBundle} initialEntries={[longMissingUrl]} />
      );
    });

    expect(document.title).toBe('Page Not Found — Alder Shell Archive');
    const codeEl = container.querySelector('code');
    expect(codeEl?.getAttribute('translate')).toBe('no');
    expect(codeEl?.getAttribute('title')).toBe(longMissingUrl);
    expect(codeEl?.textContent).toContain('…');
    expect(container.textContent).toContain('We couldn’t find an archive page at');

    const searchBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Search Archive')
    );
    await act(async () => {
      searchBtn?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await waitForLazySelector(container, 'dialog[aria-label]')).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    const returnLink = container.querySelector<HTMLAnchorElement>('main a[href="/"]');
    act(() => {
      returnLink?.click();
    });
    expect(document.title).toBe('Alder Shell Archive');

    const blankConfig: KinloomSiteConfig = {
      ...siteConfig,
      site: { ...siteConfig.site, title: '   ' },
    };
    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/404']}>
          <ArchiveProvider siteConfig={blankConfig} initialBundle={sampleBundle}>
            <NotFoundPage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    expect(document.title).toBe('Page Not Found');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('resolves document.title across static, dynamic, loading, missing, blank-title, and unmanaged routes', () => {
    const peopleBySlug = new Map(richSampleBundle.people.map((p) => [p.slug, p]));
    const placesBySlug = new Map(richSampleBundle.places.map((p) => [p.slug, p]));
    const base = {
      siteTitle: 'Alder Shell Archive',
      loading: false,
      peopleBySlug,
      placesBySlug,
    };

    expect(resolveRouteDocumentTitle({ ...base, pathname: '/' })).toBe('Alder Shell Archive');
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/people' })).toBe('Alder Shell Archive');
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/', siteTitle: '   ' })).toBeNull();
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/places' })).toBe('Places — Alder Shell Archive');
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/places/' })).toBe('Places — Alder Shell Archive');
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/time' })).toBe('Time — Alder Shell Archive');
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/tree' })).toBe(
      'Family Tree — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/map' })).toBe(
      'Migration Map — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/kinship' })).toBe(
      'Kinship Finder — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/evidence' })).toBe(
      'Evidence & Sources — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/changes' })).toBe(
      'Revision History — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/admin' })).toBe(
      'Site Administration — Alder Shell Archive'
    );

    // Dynamic person and place routes: loaded, loading, missing, and blank siteTitle
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/person/sidney-jones' })).toBe(
      'Sidney Jones — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/person/missing-person', loading: true })).toBe(
      'People — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/person/missing-person', loading: false })).toBe(
      'Person Not Found — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/person/%E0%A4%A', loading: false })).toBe(
      'Person Not Found — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/place/harbor-town' })).toBe(
      'Harbor Town, Maine, USA — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/place/cove-landing' })).toBe(
      'Cove Landing — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/place/missing-place', loading: true })).toBe(
      'Places — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/place/missing-place', loading: false })).toBe(
      'Place Not Found — Alder Shell Archive'
    );
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/places', siteTitle: '   ' })).toBe('Places');
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/person/sidney-jones', siteTitle: '   ' })).toBe(
      'Sidney Jones'
    );

    // Unmatched, assistant, and plugin routes stay under child page control
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/ai-assistants' })).toBeNull();
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/custom-plugin' })).toBeNull();
    expect(resolveRouteDocumentTitle({ ...base, pathname: '/person/a/b' })).toBeNull();
  });

  it('updates document.title across built-in routes and clears stale titles when leaving NotFoundPage or AiAssistantsPage', async () => {
    const plugin: KinloomUiPlugin = {
      id: 'title-test-plugin',
      name: 'Title Test Plugin',
      slots: { appShell: () => <TestNavigationBridge /> },
      routes: [
        { path: '/plugin-view', component: BlankPluginPage },
        { path: '/plugin-titled', component: TitledPluginPage },
      ],
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <KinloomApp
          siteConfig={siteConfig}
          initialBundle={richSampleBundle}
          plugins={[plugin]}
          initialEntries={['/missing-route']}
        />
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.title).toBe('Page Not Found — Alder Shell Archive');

    // Navigating from 404 to a plugin route that does not set document.title clears the stale 404 title
    await act(async () => {
      activeTestNavigate?.('/plugin-view');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.title).toBe('Alder Shell Archive');

    // Navigating from 404 to a plugin route that sets its own document.title preserves the plugin title
    await act(async () => {
      activeTestNavigate?.('/missing-route');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.title).toBe('Page Not Found — Alder Shell Archive');
    await act(async () => {
      activeTestNavigate?.('/plugin-titled');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.title).toBe('Custom Plugin — Alder Shell Archive');

    // Navigating across built-in static and dynamic routes updates document.title
    const expectedTitles: ReadonlyArray<readonly [string, string]> = [
      ['/places', 'Places — Alder Shell Archive'],
      ['/time', 'Time — Alder Shell Archive'],
      ['/tree', 'Family Tree — Alder Shell Archive'],
      ['/map', 'Migration Map — Alder Shell Archive'],
      ['/kinship', 'Kinship Finder — Alder Shell Archive'],
      ['/evidence', 'Evidence & Sources — Alder Shell Archive'],
      ['/changes', 'Revision History — Alder Shell Archive'],
      ['/admin', 'Site Administration — Alder Shell Archive'],
      ['/person/sidney-jones', 'Sidney Jones — Alder Shell Archive'],
      ['/person/unknown-person', 'Person Not Found — Alder Shell Archive'],
      ['/place/harbor-town', 'Harbor Town, Maine, USA — Alder Shell Archive'],
      ['/place/unknown-place', 'Place Not Found — Alder Shell Archive'],
    ];

    for (const [path, expectedTitle] of expectedTitles) {
      await act(async () => {
        activeTestNavigate?.(path);
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      expect(document.title).toBe(expectedTitle);
    }

    // Navigating to /ai-assistants and then away to a plugin route restores archive title cleanly
    await act(async () => {
      activeTestNavigate?.('/ai-assistants');
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(await waitForLazySelector(container, 'main#main-content h1')).not.toBeNull();
    expect(document.title).toBe('Use with an AI Assistant — Alder Shell Archive');

    await act(async () => {
      activeTestNavigate?.('/plugin-view');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.title).toBe('Alder Shell Archive');

    act(() => {
      root.unmount();
    });
    container.remove();
  });
});
