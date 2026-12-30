/** @vitest-environment jsdom */
import type { ArchiveBundle, ArchiveDataSource, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { KinloomApp } from '../KinloomApp.js';
import { buildPeopleDirectoryModel } from '../lib/peopleDirectoryModel.js';
import { isGenericFamilyName, normalizeFamilyPrefix } from '../lib/vocabulary.js';
import { IndexDirectoryContent } from '../pages/index/IndexDirectoryContent.js';
import { IndexFilterBar } from '../pages/index/IndexFilterBar.js';
import { MapPage } from '../pages/MapPage.js';
import { PrivacyPage } from '../pages/PrivacyPage.js';
import { createStoriesUiPlugin } from '../plugins/storiesPlugin.js';
import { KinloomFooter } from './KinloomFooter.js';
import { PrivateArchiveGate } from './wiki/PrivateArchiveGate.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('maplibre-gl', () => ({
  setWorkerUrl: () => {},
  setWorkerCount: () => {},
  setMaxParallelImageRequests: () => {},
  default: {
    Map: class {
      on() {}
      off() {}
      remove() {}
      getSource() {
        return undefined;
      }
      getLayer() {
        return undefined;
      }
      fitBounds() {}
      resize() {}
    },
  },
}));

const EMPTY_BUNDLE: ArchiveBundle = {
  meta: {
    build_mode: 'public',
    generated_at: '2026-01-01T00:00:00Z',
    counts: { people: 0, living_redacted: 0, events: 0, residence_spans: 0, places: 0, sources: 0 },
  },
  people: [],
  places: [],
  events: [],
  residence_spans: [],
  place_ancestors: {},
  sources: [],
  kinship: [],
  narratives: [],
  media: [],
};

function makeConfig(familyName: string, title = 'Kinloom Family Archive'): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title,
      familyName,
      gedcomSourceName: 'KINLOOM_ARCHIVE',
      description: 'A living family history archive of stories, places, photographs, and original records.',
    },
  });
}

const mountedRoots: Array<{ unmount: () => void }> = [];

function renderElement(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  mountedRoots.push({
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  });
  return container;
}

afterEach(() => {
  while (mountedRoots.length > 0) {
    mountedRoots.pop()?.unmount();
  }
});

describe('Privacy Policy footer link, PrivateArchiveGate, and starter copy guards', () => {
  it('renders a standard /privacy anchor in KinloomFooter with and without hideNav and outside router context', () => {
    const config = makeConfig('Family');

    const outsideRouter = renderElement(
      <ArchiveProvider siteConfig={config} initialBundle={EMPTY_BUNDLE}>
        <KinloomFooter />
      </ArchiveProvider>
    );
    const outsideLink = outsideRouter.querySelector<HTMLAnchorElement>('footer a[href="/privacy"]');
    expect(outsideLink).not.toBeNull();
    expect(outsideLink?.textContent).toBe('Privacy Policy');
    expect(outsideRouter.querySelector('footer nav')).toBeNull();

    const hiddenNav = renderElement(
      <MemoryRouter>
        <ArchiveProvider siteConfig={config} initialBundle={EMPTY_BUNDLE}>
          <KinloomFooter hideNav />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const hiddenNavLink = hiddenNav.querySelector<HTMLAnchorElement>('footer a[href="/privacy"]');
    expect(hiddenNavLink).not.toBeNull();
    expect(hiddenNavLink?.textContent).toBe('Privacy Policy');
    expect(hiddenNav.querySelector('footer nav')).toBeNull();

    const fullFooter = renderElement(
      <MemoryRouter>
        <ArchiveProvider siteConfig={config} initialBundle={EMPTY_BUNDLE}>
          <KinloomFooter />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const fullFooterLink = fullFooter.querySelector<HTMLAnchorElement>('footer a[href="/privacy"]');
    expect(fullFooterLink).not.toBeNull();
    expect(fullFooter.querySelector('footer nav')).not.toBeNull();
  });

  it('exposes /privacy from PrivateArchiveGate sign-in footer', () => {
    const config = makeConfig('Family');
    const container = renderElement(
      <ArchiveProvider siteConfig={config} initialBundle={null}>
        <PrivateArchiveGate />
      </ArchiveProvider>
    );
    const privacyLink = container.querySelector<HTMLAnchorElement>('footer a[href="/privacy"]');
    expect(privacyLink).not.toBeNull();
    expect(privacyLink?.textContent).toBe('Privacy Policy');
  });

  it('renders PrivacyPage at /privacy in KinloomApp for public archives and sets aria-current on the footer link', async () => {
    const config = makeConfig('Alder Family', 'Alder Historical Archive');
    const container = renderElement(
      <KinloomApp siteConfig={config} initialBundle={EMPTY_BUNDLE} initialEntries={['/privacy']} />
    );

    await vi.waitFor(() => {
      expect(container.querySelector('main h1')?.textContent).toBe('Privacy Policy');
    });

    expect(document.title).toBe('Privacy Policy — Alder Historical Archive');
    expect(container.textContent).toContain(
      'Alder Historical Archive is a non-commercial, public family history archive maintained for the Alder family.'
    );
    expect(container.textContent).toContain('Information Used for Sign-In');
    expect(container.textContent).toContain('Protection of Living Relatives');
    expect(container.textContent).toContain('No Advertising or Third-Party Sharing');
    expect(container.textContent).toContain('Account Removal and Questions');
    expect(container.querySelector<HTMLAnchorElement>('main a[href="/"]')?.textContent).toContain(
      'Return to Alder Historical Archive'
    );
    const footerPrivacyLink = container.querySelector<HTMLAnchorElement>('footer a[href="/privacy"]');
    expect(footerPrivacyLink?.getAttribute('aria-current')).toBe('page');
  });

  it('allows /privacy to bypass PrivateArchiveGate when bundle is null and renders private-mode policy copy with minimal gated chrome', async () => {
    const config = makeConfig('Family', 'Alder Private Archive');
    const gatedDataSource: ArchiveDataSource = {
      loadArchive: async () => {
        throw new Error('Authentication required');
      },
      loadReadings: async () => null,
      requestMagicLink: async () => ({ sent: true }),
    };

    const container = renderElement(
      <KinloomApp
        siteConfig={config}
        dataSource={gatedDataSource}
        initialBundle={null}
        initialAuthState={{
          session: {
            authenticated: false,
            principal_kind: 'anonymous',
            role: 'viewer',
          },
          authProviders: { google: false, magicLink: true },
          capabilities: {
            canEdit: false,
            canManageSite: false,
            canUploadMedia: false,
            hasRevisionHistory: false,
            hasTalk: false,
            hasMcp: false,
          },
        }}
        initialEntries={['/privacy']}
      />
    );

    await vi.waitFor(() => {
      expect(container.querySelector('main h1')?.textContent).toBe('Privacy Policy');
    });

    expect(document.title).toBe('Privacy Policy — Alder Private Archive');
    expect(container.textContent).toContain(
      'Alder Private Archive is a non-commercial, private family history archive maintained for members of the family.'
    );
    expect(container.textContent).toContain(
      'Access to this archive is restricted to invited family members and administrators.'
    );
    expect(container.textContent).toContain(
      'contact the archive administrator who provided your invitation.'
    );
    // Gated /privacy must not mount full ExplorerTopBar navigation/search/share chrome or footer nav.
    expect(container.querySelector('header nav')).toBeNull();
    expect(container.querySelector('footer nav')).toBeNull();
    expect(container.querySelector('header a[href="/"]')?.textContent).toContain('Alder Private Archive');
  });

  it('adapts PrivacyPage living-person disclosures to siteConfig.privacy and detects Cloudflare Web Analytics beacon and explicit disclosures', () => {
    const customPrivacyConfig = parseKinloomConfig({
      site: {
        title: 'Alder Private Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
      },
      privacy: {
        stripLivingPortraits: false,
        privateModeShowsBirthDate: true,
      },
    });
    const beaconScript = document.createElement('script');
    beaconScript.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    beaconScript.setAttribute('data-cf-beacon', '{"token":"0123456789abcdef0123456789abcdef"}');
    document.head.append(beaconScript);
    try {
      const container = renderElement(
        <MemoryRouter initialEntries={['/privacy']}>
          <ArchiveProvider siteConfig={customPrivacyConfig} initialBundle={EMPTY_BUNDLE}>
            <PrivacyPage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      expect(container.textContent).toContain(
        'birth dates, and optional portraits enabled by this archive. Public views and permanent PDF/EPUB books redact all living people.'
      );
      expect(container.textContent).toContain('cookie-free Cloudflare Web Analytics');
      expect(container.textContent).not.toContain(
        'This archive embeds zero tracking pixels or behavioral analytics trackers.'
      );
      expect(container.textContent).toContain(
        'Use Sign Out in the account menu to end your session on this browser.'
      );
      expect(container.textContent).not.toContain('session revocation');
    } finally {
      beaconScript.remove();
    }

    const birthDateOnlyConfig = parseKinloomConfig({
      site: {
        title: 'Alder Private Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
      },
      privacy: {
        stripLivingPortraits: true,
        privateModeShowsBirthDate: true,
      },
    });
    const birthDateContainer = renderElement(
      <MemoryRouter initialEntries={['/privacy']}>
        <ArchiveProvider siteConfig={birthDateOnlyConfig} initialBundle={EMPTY_BUNDLE}>
          <PrivacyPage
            disclosures={[
              {
                id: 'visit-stats',
                summary: 'Aggregate page visit counts are stored without cookies.',
                replacesZeroAnalyticsClaim: false,
              },
            ]}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(birthDateContainer.textContent).toContain(
      'birth dates, and hide their portraits and living-linked media.'
    );
    expect(birthDateContainer.textContent).toContain(
      'This archive embeds zero tracking pixels or behavioral analytics trackers.'
    );
    expect(birthDateContainer.textContent).toContain(
      'Aggregate page visit counts are stored without cookies.'
    );

    const portraitsOnlyConfig = parseKinloomConfig({
      site: {
        title: 'Alder Private Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
      },
      privacy: {
        stripLivingPortraits: false,
        privateModeShowsBirthDate: false,
      },
    });
    const portraitsOnlyContainer = renderElement(
      <MemoryRouter initialEntries={['/privacy']}>
        <ArchiveProvider siteConfig={portraitsOnlyConfig} initialBundle={EMPTY_BUNDLE}>
          <PrivacyPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(portraitsOnlyContainer.textContent).toContain(
      'birth years, and optional portraits enabled by this archive.'
    );
  });

  it('links Family Stories to /stories when storiesUiPlugin is active and falls back to #person-family-stories only for shared family stories', () => {
    const config = makeConfig('Alder');
    const { bundle: bundleWithNarratives } = compileArchive({
      siteConfig: config,
      mode: 'public',
      people: [
        {
          id: 'p-sidney',
          slug: 'sidney-jones-1840',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'core',
          birth_edtf: '1840',
          death_edtf: '1912',
          portrait_url: null,
        },
        {
          id: 'p-alex',
          slug: 'alex-garcia-1844',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'core',
          birth_edtf: '1844',
          death_edtf: '1918',
          portrait_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [
        {
          id: 'n-1',
          slug: 'winter-crossing',
          kind: 'family_story',
          title: 'The Winter Crossing',
          person_ids: ['p-sidney', 'p-alex'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'A family recollection.',
          summary: 'A family recollection.',
        },
      ],
    });

    const withStoriesPlugin = renderElement(
      <MemoryRouter initialEntries={['/stories']}>
        <ArchiveProvider
          siteConfig={config}
          initialBundle={bundleWithNarratives}
          plugins={[createStoriesUiPlugin({ staticStories: [] })]}
        >
          <KinloomFooter />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const pluginStoriesLink = withStoriesPlugin.querySelector<HTMLAnchorElement>('footer a[href="/stories"]');
    expect(pluginStoriesLink).not.toBeNull();
    expect(pluginStoriesLink?.textContent).toBe('Family Stories');
    expect(pluginStoriesLink?.getAttribute('aria-current')).toBe('page');
    expect(
      withStoriesPlugin.querySelector('footer a[href="/person/sidney-jones-1840#person-family-stories"]')
    ).toBeNull();

    const withoutStoriesPlugin = renderElement(
      <MemoryRouter initialEntries={['/person/sidney-jones-1840']}>
        <ArchiveProvider siteConfig={config} initialBundle={bundleWithNarratives}>
          <KinloomFooter />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const fallbackLink = withoutStoriesPlugin.querySelector<HTMLAnchorElement>(
      'footer a[href="/person/sidney-jones-1840#person-family-stories"]'
    );
    expect(fallbackLink).not.toBeNull();
    expect(fallbackLink?.textContent).toBe('Stories: Sidney Jones');
    expect(fallbackLink?.getAttribute('aria-current')).toBeNull();

    // Disabled stories plugin must not emit a dead /stories link.
    const disabledStoriesPlugin = renderElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={config}
          initialBundle={EMPTY_BUNDLE}
          plugins={[createStoriesUiPlugin({ enabled: false, staticStories: [] })]}
        >
          <KinloomFooter />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(disabledStoriesPlugin.querySelector('footer a[href="/stories"]')).toBeNull();

    // Restricted stories plugin route must stay hidden for anonymous viewers.
    const adminOnlyStoriesPlugin = renderElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={config}
          initialBundle={EMPTY_BUNDLE}
          plugins={[createStoriesUiPlugin({ navMinRole: 'admin', staticStories: [] })]}
        >
          <KinloomFooter />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(adminOnlyStoriesPlugin.querySelector('footer a[href="/stories"]')).toBeNull();

    // Subpath baseUrl (e.g. GitHub Pages /kinloom/) must prefix /privacy and router links.
    const subpathWithPlugin = renderElement(
      <MemoryRouter basename="/kinloom" initialEntries={['/kinloom/']}>
        <ArchiveProvider
          siteConfig={config}
          baseUrl="/kinloom/"
          initialBundle={bundleWithNarratives}
          plugins={[createStoriesUiPlugin({ staticStories: [] })]}
        >
          <KinloomFooter />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(subpathWithPlugin.querySelector('footer a[href="/kinloom/privacy"]')).not.toBeNull();
    expect(subpathWithPlugin.querySelector('footer a[href="/kinloom/stories"]')).not.toBeNull();
    expect(subpathWithPlugin.querySelector('footer a[href="/privacy"]')).toBeNull();

    const subpathFallback = renderElement(
      <MemoryRouter basename="/kinloom" initialEntries={['/kinloom/']}>
        <ArchiveProvider siteConfig={config} baseUrl="/kinloom/" initialBundle={bundleWithNarratives}>
          <KinloomFooter />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(
      subpathFallback.querySelector(
        'footer a[href="/kinloom/person/sidney-jones-1840#person-family-stories"]'
      )
    ).not.toBeNull();

    // A person with only a single-person legacy biography does not render #person-family-stories, so omit fallback link.
    const { bundle: bundleWithOnlyBio } = compileArchive({
      siteConfig: config,
      mode: 'public',
      people: [
        {
          id: 'p-bio-only',
          slug: 'sidney-bio-only',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'U',
          is_living: false,
          lineage_group: 'core',
          birth_edtf: '1840',
          death_edtf: '1912',
          portrait_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [
        {
          id: 'n-bio',
          slug: 'sidney-bio',
          title: 'Sidney Biography',
          person_ids: ['p-bio-only'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'A personal biography.',
          summary: 'A personal biography.',
        },
      ],
    });
    const bioOnlyFooter = renderElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={config} initialBundle={bundleWithOnlyBio}>
          <KinloomFooter />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(bioOnlyFooter.querySelector('footer a[href*="#person-family-stories"]')).toBeNull();

    const withoutNarratives = renderElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={config} initialBundle={EMPTY_BUNDLE}>
          <KinloomFooter />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(withoutNarratives.querySelector('footer a[href*="#person-family-stories"]')).toBeNull();
    expect(withoutNarratives.querySelector('footer a[href="/stories"]')).toBeNull();

    const { bundle: bundleWithOnlyUnlinkedNarrative } = compileArchive({
      siteConfig: config,
      mode: 'public',
      people: [],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [
        {
          id: 'n-unlinked',
          slug: 'general-note',
          title: 'General Note',
          person_ids: [],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Archive note.',
          summary: 'Archive note.',
        },
      ],
    });
    const unlinkedNarratives = renderElement(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={config} initialBundle={bundleWithOnlyUnlinkedNarrative}>
          <KinloomFooter />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(unlinkedNarratives.querySelector('footer a[href*="#person-family-stories"]')).toBeNull();

    const doubledFamilyConfig = makeConfig('Family Family', 'Shared Archive');
    const doubledFamilyPrivacy = renderElement(
      <KinloomApp
        siteConfig={doubledFamilyConfig}
        initialBundle={EMPTY_BUNDLE}
        initialEntries={['/privacy']}
      />
    );
    expect(doubledFamilyPrivacy.textContent).toContain('Shared Archive');
    expect(doubledFamilyPrivacy.textContent).toContain('maintained for the family.');
    expect(doubledFamilyPrivacy.textContent).not.toContain('Family family');
  });

  it('uses relative-facing copy in EmptyArchiveNotice for both viewers and admins', () => {
    const config = makeConfig('Family');
    const model = buildPeopleDirectoryModel({
      bundle: EMPTY_BUNDLE,
      siteConfig: config,
      placesById: new Map(),
      filter: { view: 'generation', branch: 'all', onlyWithPhotos: false, query: '' },
    });

    const viewerContainer = renderElement(
      <MemoryRouter>
        <IndexDirectoryContent
          totalPeopleCount={0}
          model={model}
          view="generation"
          query=""
          onlyWithPhotos={false}
          hasActiveQuery={false}
          hasActiveFilters={false}
          expandedSectionIds={new Set()}
          isGroupOpen={() => false}
          hasAnyOpenSection={false}
          placesById={new Map()}
          personThumbMap={new Map()}
          baseUrl="/"
          canEdit={false}
          canManageSite={false}
          onboarding={null}
          onToggleGroup={() => {}}
          onOpenGroup={() => {}}
          onAddPerson={() => {}}
          onClearFilters={() => {}}
          onExpandSection={() => {}}
        />
      </MemoryRouter>
    );
    expect(viewerContainer.textContent).toContain('Family Archive');
    expect(viewerContainer.textContent).toContain('Each person profile brings together');
    expect(viewerContainer.textContent).not.toContain('Archive Preview');
    expect(viewerContainer.textContent).not.toContain('person card');

    const adminContainer = renderElement(
      <MemoryRouter>
        <IndexDirectoryContent
          totalPeopleCount={0}
          model={model}
          view="generation"
          query=""
          onlyWithPhotos={false}
          hasActiveQuery={false}
          hasActiveFilters={false}
          expandedSectionIds={new Set()}
          isGroupOpen={() => false}
          hasAnyOpenSection={false}
          placesById={new Map()}
          personThumbMap={new Map()}
          baseUrl="/"
          canEdit={true}
          canManageSite={true}
          onboarding={null}
          onToggleGroup={() => {}}
          onOpenGroup={() => {}}
          onAddPerson={() => {}}
          onClearFilters={() => {}}
          onExpandSection={() => {}}
        />
      </MemoryRouter>
    );
    expect(adminContainer.textContent).toContain('Open archive settings');
    expect(adminContainer.textContent).not.toContain('Open Getting Started Checklist');
  });

  it('drops generic or trailing Family from IndexFilterBar search aria-label while preserving custom surnames', () => {
    const renderSearchAria = (familyName: string): string | null => {
      const config = makeConfig(familyName);
      const model = buildPeopleDirectoryModel({
        bundle: EMPTY_BUNDLE,
        siteConfig: config,
        placesById: new Map(),
        filter: { view: 'generation', branch: 'all', onlyWithPhotos: false, query: '' },
      });
      const container = renderElement(
        <IndexFilterBar
          familyName={familyName}
          view="generation"
          branch="all"
          query=""
          onlyWithPhotos={false}
          hasActiveFilters={false}
          showBranchSelector={false}
          model={model}
          mobileFiltersOpen={false}
          showToggleAll={false}
          allExpanded={false}
          onToggleAll={() => {}}
          onSetMobileFiltersOpen={() => {}}
          onViewChange={() => {}}
          onBranchChange={() => {}}
          onQueryChange={() => {}}
          onQueryTrim={() => {}}
          onTogglePhotos={() => {}}
          onClearFilters={() => {}}
        />
      );
      return (
        container.querySelector<HTMLInputElement>('input[type="search"]')?.getAttribute('aria-label') ?? null
      );
    };

    expect(renderSearchAria('Family')).toBe('Filter people by name or place');
    expect(renderSearchAria('Alder')).toBe('Filter Alder people by name or place');
    expect(renderSearchAria('Alder Family')).toBe('Filter Alder people by name or place');
  });

  it('drops generic or trailing Family from MapPage heading while preserving custom surnames', () => {
    const renderMapHeading = (familyName: string): string => {
      const config = makeConfig(familyName);
      const container = renderElement(
        <MemoryRouter initialEntries={['/map']}>
          <ArchiveProvider siteConfig={config} initialBundle={EMPTY_BUNDLE}>
            <MapPage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      return container.querySelector('h1')?.textContent ?? '';
    };

    expect(renderMapHeading('Family')).toBe('Migration Map');
    expect(renderMapHeading('Alder')).toBe('Alder Migration Map');
    expect(renderMapHeading('Alder Family')).toBe('Alder Migration Map');
  });

  it('normalizes family prefixes in linear time without backtracking on repeated whitespace', () => {
    expect(isGenericFamilyName(undefined)).toBe(true);
    expect(isGenericFamilyName('   ')).toBe(true);
    expect(isGenericFamilyName('Family')).toBe(true);
    expect(isGenericFamilyName('Alder')).toBe(false);

    expect(normalizeFamilyPrefix(undefined)).toBe('');
    expect(normalizeFamilyPrefix('Family')).toBe('');
    expect(normalizeFamilyPrefix('Family   FAMILY')).toBe('');
    expect(normalizeFamilyPrefix('Alder   Family')).toBe('Alder');
    expect(normalizeFamilyPrefix('Myfamily')).toBe('Myfamily');

    const longInput = `a${' '.repeat(50_000)}b`;
    const t0 = performance.now();
    expect(normalizeFamilyPrefix(longInput)).toBe(longInput);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
