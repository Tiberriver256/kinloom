/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { buildPeopleDirectoryModel } from '../lib/peopleDirectoryModel.js';
import { isGenericFamilyName, normalizeFamilyPrefix } from '../lib/vocabulary.js';
import { IndexDirectoryContent } from '../pages/index/IndexDirectoryContent.js';
import { IndexFilterBar } from '../pages/index/IndexFilterBar.js';
import { MapPage } from '../pages/MapPage.js';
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

    // Outside router context
    const outsideRouter = renderElement(
      <ArchiveProvider siteConfig={config} initialBundle={EMPTY_BUNDLE}>
        <KinloomFooter />
      </ArchiveProvider>
    );
    const outsideLink = outsideRouter.querySelector<HTMLAnchorElement>('footer a[href="/privacy"]');
    expect(outsideLink).not.toBeNull();
    expect(outsideLink?.textContent).toBe('Privacy Policy');
    expect(outsideRouter.querySelector('footer nav')).toBeNull();

    // Inside router with hideNav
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

    // Inside router with nav visible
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

  it('uses relative-facing copy in EmptyArchiveNotice for both viewers and admins', () => {
    const config = makeConfig('Family');
    const model = buildPeopleDirectoryModel({
      bundle: EMPTY_BUNDLE,
      siteConfig: config,
      placesById: new Map(),
      filter: { view: 'era', branch: 'all', onlyWithPhotos: false, query: '' },
    });

    const viewerContainer = renderElement(
      <MemoryRouter>
        <IndexDirectoryContent
          totalPeopleCount={0}
          model={model}
          view="era"
          query=""
          onlyWithPhotos={false}
          hasActiveQuery={false}
          hasActiveFilters={false}
          shouldVirtualizeSections={false}
          expandedSectionIds={new Set()}
          livingExpanded={false}
          placesById={new Map()}
          personThumbMap={new Map()}
          baseUrl="/"
          canEdit={false}
          canManageSite={false}
          onboarding={null}
          onAddPerson={() => {}}
          onClearFilters={() => {}}
          onExpandSection={() => {}}
          onSetLivingExpanded={() => {}}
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
          view="era"
          query=""
          onlyWithPhotos={false}
          hasActiveQuery={false}
          hasActiveFilters={false}
          shouldVirtualizeSections={false}
          expandedSectionIds={new Set()}
          livingExpanded={false}
          placesById={new Map()}
          personThumbMap={new Map()}
          baseUrl="/"
          canEdit={true}
          canManageSite={true}
          onboarding={null}
          onAddPerson={() => {}}
          onClearFilters={() => {}}
          onExpandSection={() => {}}
          onSetLivingExpanded={() => {}}
        />
      </MemoryRouter>
    );
    expect(adminContainer.textContent).toContain('Open archive settings');
    expect(adminContainer.textContent).not.toContain('Open Admin setup');
  });

  it('drops generic or trailing Family from IndexFilterBar search aria-label while preserving custom surnames', () => {
    const renderSearchAria = (familyName: string): string | null => {
      const config = makeConfig(familyName);
      const model = buildPeopleDirectoryModel({
        bundle: EMPTY_BUNDLE,
        siteConfig: config,
        placesById: new Map(),
        filter: { view: 'era', branch: 'all', onlyWithPhotos: false, query: '' },
      });
      const container = renderElement(
        <IndexFilterBar
          familyName={familyName}
          view="era"
          branch="all"
          query=""
          onlyWithPhotos={false}
          hasActiveFilters={false}
          showBranchSelector={false}
          model={model}
          mobileFiltersOpen={false}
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
