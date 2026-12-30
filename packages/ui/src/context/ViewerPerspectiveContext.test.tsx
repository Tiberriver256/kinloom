import type { ArchiveBundle, KinloomSiteConfig, Person } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import {
  AccountInstallAppItem,
  AccountMenuHeader,
  AccountShareAndSignInItems,
  AccountSignOutItem,
  AccountSubscribeItems,
  AccountViewerPerspectiveSection,
} from '../components/topBar/AccountMenuActionSections.js';
import { KinloomApp } from '../KinloomApp.js';
import { PersonPage } from '../pages/PersonPage.js';
import { ArchiveProvider } from './ArchiveProvider.js';
import {
  isEligibleViewerPerspectivePerson,
  readStoredViewerPersonId,
  useOptionalViewerPerspective,
  useViewerPerspective,
  VIEWER_PERSPECTIVE_STORAGE_KEY,
  ViewerPerspectiveProvider,
  writeStoredViewerPersonId,
} from './ViewerPerspectiveContext.js';
import {
  formatViewerRelationshipChipText,
  resolveViewerKinshipBadge,
  useViewerKinshipLabel,
} from './viewerKinshipBadge.js';

(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;

const mountedRoots: Array<{ root: Root; container: HTMLElement }> = [];

afterEach(() => {
  while (mountedRoots.length > 0) {
    const entry = mountedRoots.pop();
    if (!entry) {
      break;
    }
    act(() => {
      entry.root.unmount();
    });
    entry.container.remove();
  }
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

function mountElement(element: React.ReactElement): HTMLElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.push({ root, container });
  act(() => {
    root.render(element);
  });
  return container;
}

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function makePerson(overrides: Partial<Person> & { id: string; full_name: string }): Person {
  const parts = overrides.full_name.trim().split(/\s+/);
  return {
    slug: overrides.slug ?? overrides.id,
    given_name: overrides.given_name ?? parts[0] ?? '',
    surname: overrides.surname ?? (parts.length > 1 ? (parts.at(-1) ?? '') : ''),
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: overrides.birth_year ? String(overrides.birth_year) : '',
    death_edtf: overrides.death_year ? String(overrides.death_year) : '',
    portrait_url: null,
    birth_year: null,
    death_year: null,
    event_count: 1,
    media_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

function makeFamilyBundle(buildMode: 'public' | 'private' = 'public'): ArchiveBundle {
  const people: Person[] = [
    makePerson({
      id: 'per_grandparent',
      slug: 'sidney-jones-sr',
      full_name: 'Sidney Jones Sr.',
      birth_year: 1850,
      death_year: 1922,
    }),
    makePerson({
      id: 'per_parent',
      slug: 'clara-jones',
      full_name: 'Clara Jones',
      birth_year: 1880,
      death_year: 1955,
    }),
    makePerson({
      id: 'per_uncle',
      slug: 'arthur-jones',
      full_name: 'Arthur Jones',
      alt_names: ['Artie Jones'],
      birth_year: 1883,
      death_year: 1961,
    }),
    makePerson({
      id: 'per_viewer',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      birth_year: 1910,
      death_year: 1995,
    }),
    makePerson({
      id: 'per_child',
      slug: 'elena-zhang',
      full_name: 'Elena Zhang',
      birth_year: 1938,
      death_year: 2018,
    }),
    makePerson({
      id: 'per_unconnected',
      slug: 'morgan-outsider',
      full_name: 'Morgan Outsider',
      birth_year: 1890,
      death_year: 1960,
    }),
    makePerson({
      id: 'per_living_named',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      is_living: true,
      birth_year: 1992,
      death_year: null,
    }),
    makePerson({
      id: 'per_living_redacted',
      slug: 'living-1',
      full_name: 'Living',
      is_living: true,
      birth_year: null,
      death_year: null,
    }),
  ];

  return {
    meta: {
      build_mode: buildMode,
      generated_at: '2026-01-01T00:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 1,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
      },
    },
    people,
    places: [],
    events: [],
    residence_spans: [],
    place_ancestors: {},
    sources: [],
    kinship: [
      { from: 'per_grandparent', to: 'per_parent', relation: 'parent' },
      { from: 'per_grandparent', to: 'per_uncle', relation: 'parent' },
      { from: 'per_parent', to: 'per_viewer', relation: 'parent' },
      { from: 'per_viewer', to: 'per_child', relation: 'parent' },
      { from: 'per_child', to: 'per_living_named', relation: 'parent' },
    ],
    narratives: [],
    media: [],
  };
}

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Jones Family Archive',
    familyName: 'Jones',
    gedcomSourceName: 'JONES',
  },
});

describe('ViewerPerspectiveContext pure helpers and privacy boundaries', () => {
  it('enforces living-person privacy across public and private build modes', () => {
    const deceased = makePerson({ id: 'd', full_name: 'Sidney Jones', is_living: false });
    const namedLiving = makePerson({ id: 'ln', full_name: 'Alex Garcia', is_living: true });
    const redactedLiving = makePerson({ id: 'lr', full_name: 'Living', is_living: true });

    expect(isEligibleViewerPerspectivePerson(deceased, 'public')).toBe(true);
    expect(isEligibleViewerPerspectivePerson(namedLiving, 'public')).toBe(false);
    expect(isEligibleViewerPerspectivePerson(redactedLiving, 'public')).toBe(false);

    expect(isEligibleViewerPerspectivePerson(deceased, 'private')).toBe(true);
    expect(isEligibleViewerPerspectivePerson(namedLiving, 'private')).toBe(true);
    expect(isEligibleViewerPerspectivePerson(redactedLiving, 'private')).toBe(false);
  });

  it('formats relationship chip text for "of" suffixes and phrasing labels', () => {
    expect(formatViewerRelationshipChipText('Great-Aunt / Great-Uncle of', 'Elena Zhang')).toBe(
      'Great-Aunt / Great-Uncle of Elena Zhang'
    );
    expect(formatViewerRelationshipChipText('Connected by 5 genealogical steps', 'Elena Zhang')).toBe(
      'Connected by 5 genealogical steps to Elena Zhang'
    );
    expect(formatViewerRelationshipChipText('', 'Elena Zhang')).toBe('');
  });

  it('reads, writes, clears, and handles null/throwing storage safely', () => {
    expect(readStoredViewerPersonId(null)).toBeNull();
    expect(() => {
      writeStoredViewerPersonId('per_viewer', null);
    }).not.toThrow();

    expect(readStoredViewerPersonId()).toBeNull();
    writeStoredViewerPersonId('  per_viewer  ');
    expect(window.sessionStorage.getItem(VIEWER_PERSPECTIVE_STORAGE_KEY)).toBe('per_viewer');
    expect(readStoredViewerPersonId()).toBe('per_viewer');

    writeStoredViewerPersonId(null);
    expect(readStoredViewerPersonId()).toBeNull();

    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    expect(readStoredViewerPersonId()).toBeNull();
    expect(() => {
      writeStoredViewerPersonId('per_viewer');
    }).not.toThrow();
    getItemSpy.mockRestore();
    setItemSpy.mockRestore();
  });

  it('resolves kinship badges via cached edge graph and invalidates when kinship edges change', () => {
    const publicBundle = makeFamilyBundle('public');
    const byId = new Map(publicBundle.people.map((p) => [p.id, p]));
    const elena = byId.get('per_child')!;
    const arthur = byId.get('per_uncle')!;
    const outsider = byId.get('per_unconnected')!;
    const livingNamed = byId.get('per_living_named')!;

    const badge = resolveViewerKinshipBadge({
      bundle: publicBundle,
      viewerPerson: elena,
      targetPerson: arthur,
    });
    expect(badge).toEqual({
      viewerPerson: elena,
      targetPerson: arthur,
      relationshipLabel: 'Great-Aunt / Great-Uncle of',
      chipText: 'Great-Aunt / Great-Uncle of Elena Zhang',
      kinshipHref: '/kinship?from=arthur-jones&to=elena-zhang',
      stepCount: 4,
    });

    // Second call hits WeakMap cache
    const cachedBadge = resolveViewerKinshipBadge({
      bundle: publicBundle,
      viewerPerson: elena,
      targetPerson: arthur,
    });
    expect(cachedBadge?.chipText).toBe('Great-Aunt / Great-Uncle of Elena Zhang');

    // Same person, unconnected, and public living targets return null
    expect(
      resolveViewerKinshipBadge({ bundle: publicBundle, viewerPerson: elena, targetPerson: elena })
    ).toBeNull();
    expect(
      resolveViewerKinshipBadge({ bundle: publicBundle, viewerPerson: elena, targetPerson: outsider })
    ).toBeNull();
    expect(
      resolveViewerKinshipBadge({ bundle: publicBundle, viewerPerson: elena, targetPerson: livingNamed })
    ).toBeNull();

    // Mutating bundle.kinship reference invalidates cache cleanly
    const mutatedBundle: ArchiveBundle = { ...publicBundle, kinship: [] };
    expect(
      resolveViewerKinshipBadge({ bundle: mutatedBundle, viewerPerson: elena, targetPerson: arthur })
    ).toBeNull();
  });
});

interface ProbeSnapshot {
  optional: ReturnType<typeof useOptionalViewerPerspective>;
  resolved: ReturnType<typeof useViewerPerspective>;
  badge: ReturnType<typeof useViewerKinshipLabel>;
}

const ViewerPerspectiveProbe: React.FC<{
  readonly targetPersonId: string | null | undefined;
  readonly snapshotRef: { current: ProbeSnapshot | null };
}> = ({ targetPersonId, snapshotRef }) => {
  const optional = useOptionalViewerPerspective();
  const resolved = useViewerPerspective();
  const badge = useViewerKinshipLabel(targetPersonId);
  useEffect(() => {
    snapshotRef.current = { optional, resolved, badge };
  }, [optional, resolved, badge, snapshotRef]);
  return null;
};

describe('ViewerPerspectiveContext hooks, Account menu selector, and PersonPage chip', () => {
  it('returns safe defaults outside ViewerPerspectiveProvider and handles missing bundle or target', () => {
    const outsideRef: { current: ProbeSnapshot | null } = { current: null };
    mountElement(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={makeFamilyBundle('public')}>
        <ViewerPerspectiveProbe targetPersonId="per_uncle" snapshotRef={outsideRef} />
      </ArchiveProvider>
    );

    expect(outsideRef.current).not.toBeNull();
    expect(outsideRef.current?.optional).toBeNull();
    expect(outsideRef.current?.resolved.viewerPersonId).toBeNull();
    expect(outsideRef.current?.resolved.selectablePeople).toEqual([]);
    expect(outsideRef.current?.badge).toBeNull();
    expect(() => {
      outsideRef.current?.resolved.setViewerPersonId('per_viewer');
      outsideRef.current?.resolved.clearViewerPerson();
    }).not.toThrow();

    const missingTargetRef: { current: ProbeSnapshot | null } = { current: null };
    mountElement(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={makeFamilyBundle('public')}>
        <ViewerPerspectiveProvider initialViewerPersonId="per_child">
          <ViewerPerspectiveProbe targetPersonId="per_does_not_exist" snapshotRef={missingTargetRef} />
        </ViewerPerspectiveProvider>
      </ArchiveProvider>
    );
    expect(missingTargetRef.current?.resolved.viewerPersonId).toBe('per_child');
    expect(missingTargetRef.current?.badge).toBeNull();

    const nullBundleRef: { current: ProbeSnapshot | null } = { current: null };
    mountElement(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={null}
        loader={{
          loadArchive: () => new Promise<ArchiveBundle>(() => {}),
          loadReadings: async () => null,
        }}
      >
        <ViewerPerspectiveProvider initialViewerPersonId="per_child">
          <ViewerPerspectiveProbe targetPersonId="per_uncle" snapshotRef={nullBundleRef} />
        </ViewerPerspectiveProvider>
      </ArchiveProvider>
    );
    expect(nullBundleRef.current?.resolved.selectablePeople).toEqual([]);
    expect(nullBundleRef.current?.resolved.viewerPerson).toBeNull();
  });

  it('persists selection via sessionStorage, filters in Account menu without adding topbar buttons, and updates PersonPage chip', async () => {
    const publicBundle = makeFamilyBundle('public');
    const onClose = vi.fn();

    const container = mountElement(
      <MemoryRouter initialEntries={['/person/arthur-jones']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={publicBundle}>
          <ViewerPerspectiveProvider>
            <ExplorerTopBar />
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
            </Routes>
          </ViewerPerspectiveProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );

    // Default state: no relationship chip on PersonPage and no View As button in topbar header
    expect(container.querySelector('[data-testid="person-viewer-kinship-chip"]')).toBeNull();
    const headerButtons = Array.from(container.querySelectorAll('header button')).map((b) =>
      b.textContent?.trim()
    );
    expect(headerButtons.some((text) => text?.includes('View as') || text?.includes('View archive'))).toBe(
      false
    );

    // Open Archive menu inside topbar (TopBarAccountMenu is lazy-loaded)
    const menuBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Archive menu"]');
    expect(menuBtn).not.toBeNull();
    act(() => {
      menuBtn?.click();
    });

    const perspectiveDetails = await vi.waitFor(() => {
      const el = container.querySelector<HTMLDetailsElement>(
        '[data-testid="account-menu-viewer-perspective"]'
      );
      expect(el).not.toBeNull();
      return el!;
    });
    expect(perspectiveDetails.querySelector('summary')?.textContent?.trim()).toContain('View archive as…');

    // Public build must never list living people in the picker
    expect(perspectiveDetails?.textContent).not.toContain('Alex Garcia');
    expect(perspectiveDetails?.textContent).not.toContain('Living');

    // Filter relatives by name and select Elena Zhang
    const filterInput = perspectiveDetails?.querySelector<HTMLInputElement>(
      'input[aria-label="Filter relatives for archive perspective"]'
    );
    expect(filterInput).not.toBeNull();
    if (filterInput) {
      setInputValue(filterInput, 'no-such-person');
    }
    expect(perspectiveDetails?.textContent).toContain('No matching relatives.');

    if (filterInput) {
      setInputValue(filterInput, 'Elena');
    }
    const elenaBtn = Array.from(
      perspectiveDetails?.querySelectorAll<HTMLButtonElement>('ul button') ?? []
    ).find((b) => b.textContent?.includes('Elena Zhang'));
    expect(elenaBtn).toBeDefined();

    act(() => {
      elenaBtn?.click();
    });

    expect(window.sessionStorage.getItem(VIEWER_PERSPECTIVE_STORAGE_KEY)).toBe('per_child');

    // PersonPage now shows quiet archival relationship chip linking to Kinship Finder
    const chip = container.querySelector<HTMLAnchorElement>('[data-testid="person-viewer-kinship-chip"]');
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain('Great-Aunt / Great-Uncle of Elena Zhang');
    expect(chip?.getAttribute('href')).toBe('/kinship?from=arthur-jones&to=elena-zhang');

    // Re-open Archive menu and verify active badge + Reset clears chip
    act(() => {
      menuBtn?.click();
    });
    const reopenedDetails = container.querySelector<HTMLDetailsElement>(
      '[data-testid="account-menu-viewer-perspective"]'
    );
    expect(reopenedDetails?.querySelector('summary')?.textContent).toContain('View as:');
    expect(reopenedDetails?.querySelector('summary')?.textContent).toContain('Elena Zhang');

    const resetBtn = reopenedDetails?.querySelector<HTMLButtonElement>(
      '[data-testid="viewer-perspective-reset"]'
    );
    expect(resetBtn).not.toBeNull();
    act(() => {
      resetBtn?.click();
    });

    expect(window.sessionStorage.getItem(VIEWER_PERSPECTIVE_STORAGE_KEY)).toBeNull();
    expect(container.querySelector('[data-testid="person-viewer-kinship-chip"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('supports alt_name/birth_year filtering, >25 truncation hint, private living relatives, and empty/no-provider guards', () => {
    const manyPeople: Person[] = [
      ...Array.from({ length: 28 }, (_, idx) =>
        makePerson({
          id: `per_m_${idx}`,
          full_name: `Relative ${String(idx + 1).padStart(2, '0')}`,
          alt_names: idx === 0 ? ['Nickname Alpha'] : [],
          birth_year: idx === 1 ? 1899 : 1800 + idx,
          death_year: 1870 + idx,
        })
      ),
      makePerson({
        id: 'per_living_priv',
        full_name: 'Alex Garcia',
        is_living: true,
        birth_year: 1995,
      }),
    ];
    const largeBundle: ArchiveBundle = {
      ...makeFamilyBundle('private'),
      people: manyPeople,
    };

    const onClose = vi.fn();
    const container = mountElement(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={largeBundle}>
        <ViewerPerspectiveProvider initialViewerPersonId="per_living_priv">
          <ul>
            <AccountViewerPerspectiveSection onCloseAccount={onClose} />
          </ul>
        </ViewerPerspectiveProvider>
      </ArchiveProvider>
    );

    expect(container.textContent).toContain('View as: Alex Garcia');
    expect(container.textContent).toContain('Enter a name to narrow 4 more relatives.');

    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Filter relatives for archive perspective"]'
    )!;
    setInputValue(input, 'Nickname Alpha');
    expect(container.textContent).toContain('Relative 01');

    setInputValue(input, '1899');
    expect(container.textContent).toContain('Relative 02');

    // Empty bundle renders null
    const emptyContainer = mountElement(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={{ ...largeBundle, people: [] }}>
        <ViewerPerspectiveProvider>
          <ul>
            <AccountViewerPerspectiveSection onCloseAccount={onClose} />
          </ul>
        </ViewerPerspectiveProvider>
      </ArchiveProvider>
    );
    expect(emptyContainer.querySelector('[data-testid="account-menu-viewer-perspective"]')).toBeNull();
  });

  it('wires ViewerPerspectiveProvider inside KinloomApp and hides chip for living/unknown stored perspective in public mode', () => {
    window.sessionStorage.setItem(VIEWER_PERSPECTIVE_STORAGE_KEY, 'per_living_named');
    const publicBundle = makeFamilyBundle('public');

    const container = mountElement(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        initialBundle={publicBundle}
        initialEntries={['/person/arthur-jones']}
      />
    );

    // Stored living person ID is rejected in public mode
    expect(container.querySelector('[data-testid="person-viewer-kinship-chip"]')).toBeNull();
  });

  it('exercises AccountMenuActionSections header, share, subscribe, install, and sign-out actions', () => {
    const onClose = vi.fn();
    const onOpenShare = vi.fn();
    const onTopBarShare = vi.fn();
    const onOpenSignIn = vi.fn();
    const onOpenCalendar = vi.fn();
    const onOpenPodcast = vi.fn();
    const onInstallApp = vi.fn();
    const onLogout = vi.fn();

    const container = mountElement(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={makeFamilyBundle('public')}>
        <ViewerPerspectiveProvider>
          <AccountMenuHeader
            isSignedInMember={true}
            isInviteViewer={false}
            memberLabel="Sidney Editor"
            session={{ authenticated: true, role: 'editor' }}
          />
          <AccountMenuHeader
            isSignedInMember={true}
            isInviteViewer={false}
            memberLabel="Sidney Viewer"
            session={{ authenticated: true, role: 'viewer' }}
          />
          <AccountMenuHeader
            isSignedInMember={false}
            isInviteViewer={true}
            memberLabel=""
            session={{ authenticated: true, inviteLabel: 'Cousins' }}
          />
          <AccountMenuHeader
            isSignedInMember={false}
            isInviteViewer={true}
            memberLabel=""
            session={{ authenticated: true }}
          />
          <ul>
            <AccountShareAndSignInItems
              isSignedInMember={true}
              canShowTopBarShare={true}
              canInviteFamily={false}
              isShareableSubpage={true}
              showInviteSignIn={true}
              onCloseAccount={onClose}
              onOpenShareModal={onOpenShare}
              onTopBarShare={onTopBarShare}
              onOpenSignIn={onOpenSignIn}
            />
            <AccountSubscribeItems
              calendarMenuLabel="Subscribe to Calendar"
              onCloseAccount={onClose}
              onOpenCalendarModal={onOpenCalendar}
              onOpenPodcastModal={onOpenPodcast}
            />
            <AccountInstallAppItem installMode="ios" onCloseAccount={onClose} onInstallApp={onInstallApp} />
            <AccountInstallAppItem
              installMode="native"
              onCloseAccount={onClose}
              onInstallApp={onInstallApp}
            />
            <AccountSignOutItem
              isSignedInMember={true}
              hasLogout={true}
              signingOut={true}
              onLogout={onLogout}
            />
          </ul>
        </ViewerPerspectiveProvider>
      </ArchiveProvider>
    );

    expect(container.textContent).toContain('Editor');
    expect(container.textContent).toContain('Viewer');
    expect(container.textContent).toContain('Invite: Cousins');
    expect(container.textContent).toContain('Family Invite');
    expect(container.textContent).toContain('Share Archive');
    expect(container.textContent).toContain('Add to Home Screen');
    expect(container.textContent).toContain('Install App');
    expect(container.textContent).toContain('Signing out…');

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="account-menu-invite-family"]')?.click();
      container.querySelector<HTMLButtonElement>('[data-testid="account-menu-share-page"]')?.click();
      container.querySelector<HTMLButtonElement>('[data-testid="account-menu-subscribe-calendar"]')?.click();
      container.querySelector<HTMLButtonElement>('[data-testid="account-menu-subscribe-podcast"]')?.click();
      container.querySelector<HTMLButtonElement>('[data-testid="account-menu-install-app"]')?.click();
    });
    expect(onOpenShare).toHaveBeenCalledWith('archive');
    expect(onOpenShare).toHaveBeenCalledWith('page');
    expect(onOpenCalendar).toHaveBeenCalledTimes(1);
    expect(onOpenPodcast).toHaveBeenCalledTimes(1);
    expect(onInstallApp).toHaveBeenCalledTimes(1);
  });
});
