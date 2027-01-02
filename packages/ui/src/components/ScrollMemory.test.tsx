/** @vitest-environment jsdom */
import type { ArchiveBundle, ArchiveDataSource, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { KinloomApp } from '../KinloomApp.js';
import { NotFoundPage } from '../pages/NotFoundPage.js';
import { createRecipesUiPlugin } from '../plugins/recipesPlugin.js';
import { createStoriesUiPlugin } from '../plugins/storiesPlugin.js';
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

    const { bundle: bundleWithStories } = compileArchive({
      siteConfig,
      mode: 'public',
      people: [
        {
          id: 'p-alex',
          slug: 'alex-garcia-1865',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'core',
          birth_edtf: '1865',
          death_edtf: '1938',
          portrait_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [
        {
          id: 'n-alex-1',
          slug: 'mill-story',
          kind: 'family_story',
          title: 'The Mill Story',
          person_ids: ['p-alex'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Recollection of the river mill.',
          summary: 'Recollection of the river mill.',
        },
      ],
    });

    act(() => {
      root.render(
        <MemoryRouter key="stories-fallback" initialEntries={['/person/alex-garcia-1865']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={bundleWithStories}>
            <KinloomFooter />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    const fallbackStoriesLink = container.querySelector<HTMLAnchorElement>(
      'footer a[href="/person/alex-garcia-1865#person-family-stories"]'
    );
    expect(fallbackStoriesLink?.textContent).toBe('Stories: Alex Garcia');
    expect(fallbackStoriesLink?.getAttribute('aria-current')).toBeNull();

    act(() => {
      root.render(
        <MemoryRouter key="stories-plugin" initialEntries={['/stories']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={bundleWithStories}
            plugins={[createStoriesUiPlugin({ staticStories: [] })]}
          >
            <KinloomFooter />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    const activeStoriesLink = container.querySelector<HTMLAnchorElement>('footer a[href="/stories"]');
    expect(activeStoriesLink?.textContent).toBe('Family Stories');
    expect(activeStoriesLink?.getAttribute('aria-current')).toBe('page');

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

    const openAccount = async () => {
      const accountBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Account menu"]');
      await act(async () => {
        accountBtn?.click();
      });
      await waitForLazySelector(container, '[data-testid="account-menu-invite-family"]');
    };

    // 1. Mobile plugin route item + ArrowDown focus cycling in Account menu
    await openAccount();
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
    await openAccount();
    const guideItems = [
      ...container.querySelectorAll<HTMLButtonElement>('nav [aria-label="Guide and help"] button'),
    ];
    expect(guideItems.length).toBeGreaterThanOrEqual(4);
    act(() => {
      guideItems[0]?.click();
    });

    await openAccount();
    const checklistBtn = [...container.querySelectorAll<HTMLButtonElement>('nav button')].find((b) =>
      b.textContent?.includes('Getting Started Checklist')
    );
    act(() => {
      checklistBtn?.click();
    });

    await openAccount();
    const shortcutsBtn = [...container.querySelectorAll<HTMLButtonElement>('nav button')].find((b) =>
      b.textContent?.includes('Keyboard Shortcuts')
    );
    act(() => {
      shortcutsBtn?.click();
    });

    await openAccount();
    const resetBtn = [...container.querySelectorAll<HTMLButtonElement>('nav button')].find((b) =>
      b.textContent?.includes('Reset Tutorial')
    );
    act(() => {
      resetBtn?.click();
    });

    // 3. Recent Changes, Site Settings, and Share This Page / Invite Family
    await openAccount();
    act(() => {
      container.querySelector<HTMLAnchorElement>('nav a[href="/changes"]')?.click();
    });

    await openAccount();
    act(() => {
      container.querySelector<HTMLAnchorElement>('nav a[href="/admin"]')?.click();
    });

    await openAccount();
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
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Archive menu"]')?.click();
    });
    const pubShareBtn = (await waitForLazySelector(
      container,
      '[data-testid="archive-menu-share"]'
    )) as HTMLButtonElement | null;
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

    const codeEl = await waitForLazySelector(container, 'code');
    expect(document.title).toBe('Page Not Found — Alder Shell Archive');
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
    const titleDeadline = Date.now() + 3000;
    while (document.title !== 'Alder Shell Archive' && Date.now() < titleDeadline) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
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

  it('overrides static shell titles on deep links, redacts living people, and clears stale titles across navigation', async () => {
    const { bundle: compiledBundle } = compileArchive({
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
          sex: 'F',
          is_living: false,
          birth_edtf: '1842',
          death_edtf: '1915',
          lineage_group: 'ancestor',
          portrait_url: null,
        },
        {
          id: 'p_living',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: [],
          sex: 'M',
          is_living: true,
          birth_edtf: '1995',
          death_edtf: '',
          lineage_group: 'descendant',
          portrait_url: null,
        },
        {
          id: 'p_redacted',
          slug: 'living-placeholder',
          full_name: 'Living',
          given_name: 'Living',
          surname: '',
          alt_names: [],
          sex: 'U',
          is_living: false,
          birth_edtf: '',
          death_edtf: '',
          lineage_group: 'descendant',
          portrait_url: null,
        },
      ],
      places: [
        {
          id: 'pl_springfield',
          slug: 'springfield',
          name: 'Springfield',
          full_name: 'Springfield, Sangamon County, Illinois',
          place_type: 'town',
          parent_id: null,
          lat: 39.78,
          lng: -89.65,
        },
      ],
      events: [],
      sources: [],
      kinship: [],
    });
    const richBundle: ArchiveBundle = compiledBundle;

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      // Deep link into /places overrides a pre-existing static HTML shell <title>
      document.title = 'Static HTML Shell Title';
      await act(async () => {
        root.render(
          <KinloomApp siteConfig={siteConfig} initialBundle={richBundle} initialEntries={['/places']} />
        );
      });
      expect(document.title).toBe('Places — Alder Shell Archive');

      // Deep link into /person/sidney-jones resolves deceased person's full name
      document.title = 'Static HTML Shell Title';
      await act(async () => {
        root.render(
          <KinloomApp
            key="person-deceased"
            siteConfig={siteConfig}
            initialBundle={richBundle}
            initialEntries={['/person/sidney-jones']}
          />
        );
      });
      await waitForLazySelector(container, 'h1');
      expect(document.title).toBe('Sidney Jones — Alder Shell Archive');

      // Living person (is_living: true) is redacted as 'Living Person' in document.title
      await act(async () => {
        root.render(
          <KinloomApp
            key="person-living"
            siteConfig={siteConfig}
            initialBundle={richBundle}
            initialEntries={['/person/alex-garcia']}
          />
        );
      });
      await waitForLazySelector(container, 'h1');
      expect(document.title).toBe('Living Person — Alder Shell Archive');
      expect(document.title).not.toContain('Alex Garcia');

      // Redacted placeholder (full_name === 'Living') is also titled 'Living Person'
      await act(async () => {
        root.render(
          <KinloomApp
            key="person-redacted"
            siteConfig={siteConfig}
            initialBundle={richBundle}
            initialEntries={['/person/living-placeholder']}
          />
        );
      });
      await waitForLazySelector(container, 'h1');
      expect(document.title).toBe('Living Person — Alder Shell Archive');

      // Missing person slug sets Person Not Found
      await act(async () => {
        root.render(
          <KinloomApp
            key="person-missing"
            siteConfig={siteConfig}
            initialBundle={richBundle}
            initialEntries={['/person/unknown-person']}
          />
        );
      });
      await waitForLazySelector(container, 'h1');
      expect(document.title).toBe('Person Not Found — Alder Shell Archive');

      // Place detail sets place.name and missing place sets Place Not Found
      await act(async () => {
        root.render(
          <KinloomApp
            key="place-found"
            siteConfig={siteConfig}
            initialBundle={richBundle}
            initialEntries={['/place/springfield']}
          />
        );
      });
      await waitForLazySelector(container, 'h1');
      expect(document.title).toBe('Springfield — Alder Shell Archive');

      await act(async () => {
        root.render(
          <KinloomApp
            key="place-missing"
            siteConfig={siteConfig}
            initialBundle={richBundle}
            initialEntries={['/place/nowhere']}
          />
        );
      });
      await waitForLazySelector(container, 'h1');
      expect(document.title).toBe('Place Not Found — Alder Shell Archive');

      // Navigating from NotFoundPage to /places clears stale 404 title
      await act(async () => {
        root.render(
          <KinloomApp
            key="notfound-to-places"
            siteConfig={siteConfig}
            initialBundle={richBundle}
            initialEntries={['/missing-page']}
          />
        );
      });
      const placesLink = (await waitForLazySelector(
        container,
        'main a[href="/places"]'
      )) as HTMLAnchorElement | null;
      expect(document.title).toBe('Page Not Found — Alder Shell Archive');
      await act(async () => {
        placesLink?.click();
      });
      expect(document.title).toBe('Places — Alder Shell Archive');

      // Navigating from AiAssistantsPage back to / clears stale AI title
      await act(async () => {
        root.render(
          <KinloomApp
            key="ai-to-home"
            siteConfig={siteConfig}
            initialBundle={richBundle}
            initialEntries={['/ai-assistants']}
          />
        );
      });
      await waitForLazySelector(container, 'h1');
      expect(document.title).toBe('Use with an AI Assistant — Alder Shell Archive');
      const backHomeLink = container.querySelector<HTMLAnchorElement>('a[href="/"]');
      await act(async () => {
        backHomeLink?.click();
      });
      expect(document.title).toBe('Alder Shell Archive');

      // PrivateArchiveGate owns document.title while active, then target route title applies once unlocked
      let signedIn = false;
      const privateDataSource: ArchiveDataSource = {
        loadArchive: async () => {
          if (!signedIn) {
            throw new Error('Authentication required');
          }
          return { bundle: richBundle, etag: null, notModified: false };
        },
        loadReadings: async () => null,
        requestMagicLink: async () => ({ sent: true }),
      };
      await act(async () => {
        root.render(
          <KinloomApp
            key="private-gate-flow"
            siteConfig={siteConfig}
            initialBundle={null}
            dataSource={privateDataSource}
            session={{
              authenticated: false,
              principal_kind: 'anonymous',
            }}
            initialEntries={['/places']}
          />
        );
      });
      await waitForLazySelector(container, 'h1');
      expect(document.title).toBe('Sign In — Alder Shell Archive');

      signedIn = true;
      await act(async () => {
        root.render(
          <KinloomApp
            key="private-gate-flow"
            siteConfig={siteConfig}
            initialBundle={richBundle}
            dataSource={privateDataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'viewer',
              email: 'alex@example.com',
            }}
            initialEntries={['/places']}
          />
        );
      });
      expect(document.title).toBe('Places — Alder Shell Archive');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('resolves plugin route pageTitle, navLabel fallback, and dynamic detail titles', async () => {
    const customPlugin: KinloomUiPlugin = {
      id: 'test-title-plugin',
      name: 'Title Test Plugin',
      routes: [
        {
          path: '/custom-nav-only',
          navLabel: 'Nav Only View',
          component: () => <main id="main-content">Nav Only</main>,
        },
        {
          path: '/custom-untitled',
          component: () => <main id="main-content">Untitled</main>,
        },
      ],
    };

    const recipesPlugin = createRecipesUiPlugin({
      staticRecipes: [
        {
          id: 'rec_1',
          slug: 'buttermilk-biscuits',
          title: 'Buttermilk Biscuits',
          summary: 'Flaky heirloom biscuits.',
          course: 'bread',
          servings: '12 biscuits',
          prep_minutes: 15,
          cook_minutes: 12,
          provenance_note: 'Handwritten recipe card.',
          source_era: '1920s',
          attributed_person_id: null,
          attributed_person: null,
          ingredients: [{ id: 'i1', quantity: '2', unit: 'cups', item: 'flour', note: '', group: '' }],
          steps: [{ id: 's1', instruction: 'Bake at 425F.', note: '' }],
          story_md: '',
          tags: ['baking'],
          cover_photo_id: null,
          cover_photo_url: null,
          star_count: 0,
          comment_count: 0,
          viewer_has_starred: false,
          version: 1,
          created_by_name: 'Steward',
          updated_by_name: 'Steward',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
    });

    const storiesPlugin = createStoriesUiPlugin({
      staticStories: [
        {
          schemaVersion: 1,
          id: 'story_1',
          slug: 'prairie-crossing',
          personId: 'p_sidney',
          title: 'The Prairie Crossing',
          summary: 'A documented 1852 journey.',
          format: 'scroll',
          beats: [
            {
              id: 'b1',
              key: 'b1',
              title: 'Departure',
              body: 'Setting out in April.',
              caption: 'Trail journal entry',
              citationIds: [],
            },
          ],
          citations: [],
        },
      ],
    });

    const plugins = [customPlugin, recipesPlugin, storiesPlugin];
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      // Plugin route omitting pageTitle falls back to navLabel
      await act(async () => {
        root.render(
          <KinloomApp
            key="plugin-nav-fallback"
            siteConfig={siteConfig}
            initialBundle={sampleBundle}
            plugins={plugins}
            initialEntries={['/custom-nav-only']}
          />
        );
      });
      expect(document.title).toBe('Nav Only View — Alder Shell Archive');

      // Plugin route omitting both pageTitle and navLabel falls back to siteTitle
      await act(async () => {
        root.render(
          <KinloomApp
            key="plugin-untitled-fallback"
            siteConfig={siteConfig}
            initialBundle={sampleBundle}
            plugins={plugins}
            initialEntries={['/custom-untitled']}
          />
        );
      });
      expect(document.title).toBe('Alder Shell Archive');

      // Built-in recipes catalog uses plugin pageTitle
      await act(async () => {
        root.render(
          <KinloomApp
            key="recipes-catalog"
            siteConfig={siteConfig}
            initialBundle={sampleBundle}
            plugins={plugins}
            initialEntries={['/recipes']}
          />
        );
      });
      expect(document.title).toBe('Family Recipe Box — Alder Shell Archive');

      // RecipeDetailPage overrides with loaded recipe title
      await act(async () => {
        root.render(
          <KinloomApp
            key="recipe-detail"
            siteConfig={siteConfig}
            initialBundle={sampleBundle}
            plugins={plugins}
            initialEntries={['/recipes/buttermilk-biscuits']}
          />
        );
      });
      await waitForLazySelector(container, 'article');
      expect(document.title).toBe('Buttermilk Biscuits — Alder Shell Archive');

      // StoryPlayerPage overrides with loaded story title
      await act(async () => {
        root.render(
          <KinloomApp
            key="story-detail"
            siteConfig={siteConfig}
            initialBundle={sampleBundle}
            plugins={plugins}
            initialEntries={['/stories/prairie-crossing']}
          />
        );
      });
      await waitForLazySelector(container, 'h1');
      expect(document.title).toBe('The Prairie Crossing — Alder Shell Archive');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('skips synchronous window.scrollY reads on same-pathname query updates and debounces rapid scroll bursts while preserving exact POP restoration', () => {
    vi.useFakeTimers();
    let scrollYReadCount = 0;
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => {
        scrollYReadCount += 1;
        return scrollYValue;
      },
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <MemoryRouter initialEntries={['/']}>
            <ArchiveProvider siteConfig={siteConfig} initialBundle={sampleBundle}>
              <RouteHarness />
            </ArchiveProvider>
          </MemoryRouter>
        );
      });

      scrollYReadCount = 0;
      act(() => {
        scrollYValue = 200;
        window.dispatchEvent(new Event('scroll'));
        for (let i = 1; i <= 15; i += 1) {
          scrollYValue = 200 + i * 20;
          window.dispatchEvent(new Event('scroll'));
        }
      });
      expect(scrollYReadCount).toBe(1);

      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(scrollYReadCount).toBe(2);

      const readsBeforeSamePathQuery = scrollYReadCount;
      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="replace-query"]')?.click();
      });
      expect(scrollYReadCount).toBe(readsBeforeSamePathQuery);
      expect(scrollYValue).toBe(500);

      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="go-detail"]')?.click();
      });
      expect(scrollYValue).toBe(0);

      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="go-back"]')?.click();
      });
      expect(scrollYValue).toBe(500);
    } finally {
      vi.useRealTimers();
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});
