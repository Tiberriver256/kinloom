/** @vitest-environment jsdom */
import type { ArchiveBundle, DocumentaryStory, KinloomSiteConfig, ReadingsBundle } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStaticStoriesClient } from '../adapters/storiesClient.js';
import { ArchivalLightbox, type ArchivalLightboxItem } from '../components/ArchivalLightbox.js';
import { GlobalSearchModal } from '../components/GlobalSearchModal.js';
import { KeyboardShortcutsDialog } from '../components/GuideOverlays.js';
import { dispatchLightboxKeyDown } from '../components/lightbox/LightboxParts.js';
import { TopBarAccountMenu } from '../components/topBar/TopBarAccountMenu.js';
import { TopBarCenterActions } from '../components/topBar/TopBarCenterActions.js';
import { KinloomApp } from '../KinloomApp.js';
import { LIGHTBOX_QUADRANTS } from '../lib/lightboxModel.js';
import { useTreeCanvasInteractions } from '../pages/tree/useTreeCanvasInteractions.js';
import type { TreeViewportTransformEngine } from '../pages/tree/useTreeViewportTransform.js';
import { createStoriesUiPlugin } from '../plugins/storiesPlugin.js';
import { ArchiveDataProvider } from './ArchiveDataContext.js';
import {
  ArchiveUiProvider,
  readStoredSingleKeyShortcutsPreference,
  SINGLE_KEY_SHORTCUTS_STORAGE_KEY,
  useArchiveUi,
} from './ArchiveUiContext.js';
import { OnboardingProvider, useOnboarding } from './OnboardingContext.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Family Archive',
    familyName: 'Jones',
    gedcomSourceName: 'SHORTCUTS_TEST',
  },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [
    {
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1880-04-12',
      death_edtf: '1952-09-01',
      portrait_url: null,
    },
  ],
  places: [
    {
      id: 'plc_harbor',
      slug: 'harbor-town',
      name: 'Harbor Town',
      full_name: 'Harbor Town, Maine',
      place_type: 'town',
      parent_id: null,
      lat: 44.1,
      lng: -69.1,
    },
  ],
  events: [
    {
      id: 'evt_birth',
      title: 'Birth of Sidney Jones',
      scope: 'personal',
      event_kind: 'point_event',
      category: 'birth',
      edtf_date: '1880-04-12',
      summary: 'Born in Harbor Town',
      place_id: 'plc_harbor',
      participants: [{ person_id: 'per_sidney', role: 'principal' }],
      sources: [],
    },
  ],
  sources: [],
  kinship: [],
});

const EMPTY_READINGS: ReadingsBundle = {
  version: 1,
  documents: {},
  event_page_map: {},
};

const LIGHTBOX_ITEMS: readonly ArchivalLightboxItem[] = [
  { id: 'img-1', url: '/media/photo-1.jpg', alt: 'Photo One', caption: 'Scan 1' },
  { id: 'img-2', url: '/media/photo-2.jpg', alt: 'Photo Two', caption: 'Scan 2' },
];

const SAMPLE_DOC_STORY: DocumentaryStory = {
  schemaVersion: 1,
  id: 'doc-harbor',
  slug: 'harbor-story',
  personId: 'per_sidney',
  personName: 'Sidney Jones',
  title: 'Harbor Town Letters',
  summary: 'Synthetic documentary story for shortcut tests',
  format: 'documentary',
  aspectRatio: '16:9',
  beats: [
    {
      id: 'beat-1',
      title: 'Arrival',
      startMs: 0,
      durationMs: 4000,
      narration: 'Sidney Jones arrived in Harbor Town in 1880.',
      caption: 'Arrival in Harbor Town',
      citationIds: [],
    },
    {
      id: 'beat-2',
      title: 'Departure',
      startMs: 4000,
      durationMs: 4000,
      narration: 'Later letters trace the family westward.',
      caption: 'Letters heading west',
      citationIds: [],
    },
  ],
  citations: [],
};

async function waitForCondition(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for UI condition.`);
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

const PreferenceHarness: React.FC = () => {
  const ui = useArchiveUi();
  return (
    <div>
      <span data-testid="pref">{String(ui.singleKeyShortcutsEnabled)}</span>
      <span data-testid="search">{ui.searchOpen ? 'open' : 'closed'}</span>
      <button type="button" data-testid="disable" onClick={() => ui.setSingleKeyShortcutsEnabled(false)}>
        Disable
      </button>
      <button type="button" data-testid="enable" onClick={() => ui.setSingleKeyShortcutsEnabled(true)}>
        Enable
      </button>
      <button type="button" data-testid="close-search" onClick={ui.closeSearch}>
        Close
      </button>
    </div>
  );
};

const DialogAndTopBarHarness: React.FC = () => {
  const ui = useArchiveUi();
  const onboarding = useOnboarding();
  const accountRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dropdownRef = useRef<HTMLElement | null>(null);

  return (
    <div>
      <button type="button" data-testid="open-shortcuts" onClick={onboarding.openShortcutsDialog}>
        Open shortcuts
      </button>
      <TopBarCenterActions
        activeYear={null}
        pathname="/"
        canShowTopBarShare={false}
        topBarShareLabel="Share"
        isDark={false}
        showInviteSignIn={false}
        isSignedInMember={true}
        memberLabel="Steward"
        accountOpen={true}
        disclosureMenuId="menu-1"
        activeOverflowSection={null}
        isMobileViewport={false}
        accountMenuRef={accountRef}
        accountTriggerRef={triggerRef}
        singleKeyShortcutsEnabled={ui.singleKeyShortcutsEnabled}
        accountMenuNode={
          <TopBarAccountMenu
            disclosureMenuId="menu-1"
            accountDropdownRef={dropdownRef}
            pathname="/"
            isSignedInMember={true}
            isInviteViewer={false}
            showInviteSignIn={false}
            canShowTopBarShare={false}
            isShareableSubpage={false}
            memberLabel="Steward"
            session={null}
            capabilities={{
              canEdit: false,
              canManageSite: false,
              canUploadMedia: false,
              hasRevisionHistory: false,
              hasTalk: false,
            }}
            hasLogout={false}
            signingOut={false}
            hasOnboarding={true}
            navPluginRoutes={[]}
            preference="system"
            systemTheme="light"
            setPreference={() => {}}
            singleKeyShortcutsEnabled={ui.singleKeyShortcutsEnabled}
            setSingleKeyShortcutsEnabled={ui.setSingleKeyShortcutsEnabled}
            onCloseAccount={() => {}}
            onOpenShareModal={() => {}}
            onTopBarShare={() => {}}
            onOpenSignIn={() => {}}
            onOpenSources={() => {}}
            onOpenGuide={() => {}}
            onOpenChecklist={() => {}}
            onOpenShortcuts={onboarding.openShortcutsDialog}
            onResetOnboarding={() => {}}
            onLogout={() => {}}
          />
        }
        guideMenuNode={null}
        onOpenSources={() => {}}
        onOpenSearch={ui.openSearch}
        onTopBarShare={() => {}}
        onToggleQuickTheme={() => {}}
        onOpenSignIn={() => {}}
        onToggleAccount={() => {}}
      />
      <KeyboardShortcutsDialog />
    </div>
  );
};

const SearchHarness: React.FC = () => {
  const ui = useArchiveUi();
  const loc = useLocation();
  return (
    <div>
      <span data-testid="loc">{`${loc.pathname}${loc.search}`}</span>
      <button type="button" data-testid="open" onClick={ui.openSearch}>
        Open
      </button>
      <GlobalSearchModal />
    </div>
  );
};

const TreeHarness: React.FC<{
  readonly handleDiagramZoomBy: (factor: number) => void;
  readonly handleDiagramResetZoom: () => void;
  readonly animateFitToViewport: () => void;
  readonly animateToTransform: TreeViewportTransformEngine['animateToTransform'];
}> = ({ handleDiagramZoomBy, handleDiagramResetZoom, animateFitToViewport, animateToTransform }) => {
  const containerRef = useRef<HTMLElement | null>(null);
  const transformRef = useRef({ zoom: 1, pan: { x: 0, y: 0 } });
  const animationTargetRef = useRef<{ zoom: number; pan: { x: number; y: number } } | null>(null);
  const inertiaSpeedRef = useRef(0);
  const containerRectRef = useRef({ left: 0, top: 0, width: 800, height: 600, ts: 0 });
  const viewport: TreeViewportTransformEngine = {
    semanticZoom: 'detail',
    zoomPercent: 100,
    transformRef,
    animationTargetRef,
    inertiaSpeedRef,
    containerRectRef,
    markZooming: vi.fn(),
    cancelMotion: vi.fn(),
    scheduleTransform: vi.fn(),
    readContainerOffset: vi.fn(() => ({ left: 0, top: 0, width: 800, height: 600, ts: 0 })),
    measureSafeInsets: vi.fn(() => ({
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      viewportWidth: 800,
      viewportHeight: 600,
    })),
    clampTransform: vi.fn((t) => t),
    animateToTransform,
    ensureDiagramRectInSafeViewport: vi.fn(() => false),
    startInertia: vi.fn(),
    computeFitTransform: vi.fn(() => ({ zoom: 1, pan: { x: 0, y: 0 } })),
    computeInitialTransform: vi.fn(() => ({ zoom: 1, pan: { x: 0, y: 0 } })),
    applyInitialViewport: vi.fn(),
    fitToViewport: vi.fn(),
    animateFitToViewport,
    centerDiagramOnPoint: vi.fn(),
    centerDiagramOnPerson: vi.fn(() => true),
    scrollRollToPerson: vi.fn(() => true),
    handleDiagramZoomBy,
    handleDiagramResetZoom,
    getViewportSnapshot: vi.fn(() => ({
      zoom: 1,
      pan: { x: 0, y: 0 },
      viewportWidth: 800,
      viewportHeight: 600,
    })),
    subscribeTransform: vi.fn(() => () => {}),
  };
  useTreeCanvasInteractions({
    isReady: true,
    surface: 'diagram',
    createPersonOpen: false,
    containerRef,
    viewport,
  });
  return <main ref={containerRef} />;
};

const StandaloneShortcutsTrigger: React.FC = () => {
  const onboarding = useOnboarding();
  return (
    <>
      <button
        type="button"
        data-testid="open-shortcuts"
        onClick={() => {
          onboarding.openShortcutsDialog();
        }}
      >
        Open
      </button>
      <KeyboardShortcutsDialog />
    </>
  );
};

describe('Single-key shortcuts preference (WCAG 2.2 SC 2.1.4 / G217)', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  function mount(node: React.ReactElement): HTMLDivElement {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(node);
    });
    return container;
  }

  it('persists singleKeyShortcutsEnabled in localStorage, syncs across tabs, handles restricted storage, and gates global / while keeping Ctrl+K/Cmd+K active', () => {
    // Restricted storage fallback
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(readStoredSingleKeyShortcutsPreference()).toBe(true);

    const dom = mount(
      <ArchiveDataProvider
        siteConfig={SITE_CONFIG}
        initialBundle={TEST_BUNDLE}
        initialReadings={EMPTY_READINGS}
      >
        <ArchiveUiProvider>
          <PreferenceHarness />
        </ArchiveUiProvider>
      </ArchiveDataProvider>
    );

    // Updating state under restricted storage does not throw
    expect(dom.querySelector('[data-testid="pref"]')?.textContent).toBe('true');
    act(() => {
      dom.querySelector<HTMLButtonElement>('[data-testid="disable"]')?.click();
    });
    expect(dom.querySelector('[data-testid="pref"]')?.textContent).toBe('false');

    getItemSpy.mockRestore();
    setItemSpy.mockRestore();

    // Persist true then false in real localStorage
    act(() => {
      dom.querySelector<HTMLButtonElement>('[data-testid="enable"]')?.click();
    });
    expect(window.localStorage.getItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY)).toBe('true');

    // '/' opens search when enabled
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/' }));
    });
    expect(dom.querySelector('[data-testid="search"]')?.textContent).toBe('open');
    act(() => {
      dom.querySelector<HTMLButtonElement>('[data-testid="close-search"]')?.click();
    });

    // Disable and verify '/' is gated while Ctrl+K and Cmd+K still work
    act(() => {
      dom.querySelector<HTMLButtonElement>('[data-testid="disable"]')?.click();
    });
    expect(window.localStorage.getItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY)).toBe('false');
    expect(readStoredSingleKeyShortcutsPreference()).toBe(false);

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/' }));
    });
    expect(dom.querySelector('[data-testid="search"]')?.textContent).toBe('closed');

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
    });
    expect(dom.querySelector('[data-testid="search"]')?.textContent).toBe('open');

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }));
    });
    expect(dom.querySelector('[data-testid="search"]')?.textContent).toBe('closed');

    // Cross-tab storage event sync
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'other-key', newValue: 'true' }));
    });
    expect(dom.querySelector('[data-testid="pref"]')?.textContent).toBe('false');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: SINGLE_KEY_SHORTCUTS_STORAGE_KEY, newValue: 'true' })
      );
    });
    expect(dom.querySelector('[data-testid="pref"]')?.textContent).toBe('true');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: SINGLE_KEY_SHORTCUTS_STORAGE_KEY, newValue: 'false' })
      );
    });
    expect(dom.querySelector('[data-testid="pref"]')?.textContent).toBe('false');

    // localStorage.clear() emits storage event with key: null
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null }));
    });
    expect(dom.querySelector('[data-testid="pref"]')?.textContent).toBe('true');
  });

  it('renders accessible Single-key shortcuts switches in KeyboardShortcutsDialog and TopBarAccountMenu and updates TopBarCenterActions hints', () => {
    const dom = mount(
      <MemoryRouter>
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialReadings={EMPTY_READINGS}
        >
          <ArchiveUiProvider>
            <OnboardingProvider>
              <DialogAndTopBarHarness />
            </OnboardingProvider>
          </ArchiveUiProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );

    // Open KeyboardShortcutsDialog
    act(() => {
      dom.querySelector<HTMLButtonElement>('[data-testid="open-shortcuts"]')?.click();
    });

    const searchBtn = dom.querySelector<HTMLButtonElement>('button.nav-search-btn');
    expect(searchBtn?.getAttribute('aria-keyshortcuts')).toBe('/ Meta+K Control+K');
    expect(searchBtn?.querySelector('kbd')?.textContent).toBe('/');

    // Both switches exist and are checked by default
    const switches = [...dom.querySelectorAll<HTMLButtonElement>('button[role="switch"]')];
    expect(switches).toHaveLength(2);
    expect(switches.every((sw) => sw.getAttribute('aria-checked') === 'true')).toBe(true);

    // Toggle off via TopBarAccountMenu switch
    const menuSwitch = dom.querySelector<HTMLButtonElement>('nav button[role="switch"]');
    expect(menuSwitch?.textContent).toContain('Single-key shortcuts');
    act(() => {
      menuSwitch?.click();
    });

    expect(window.localStorage.getItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY)).toBe('false');
    expect(searchBtn?.getAttribute('aria-keyshortcuts')).toBe('Meta+K Control+K');
    expect(searchBtn?.querySelector('kbd')).toBeNull();

    const dialog = dom.querySelector('dialog');
    const dialogSwitch = dialog?.querySelector<HTMLButtonElement>('button[role="switch"]');
    expect(dialogSwitch?.getAttribute('aria-checked')).toBe('false');
    expect(dialog?.textContent).toContain('Single-key shortcuts are off');
    expect(dialog?.textContent).toContain('(/ disabled)');

    // Toggle back on via KeyboardShortcutsDialog switch
    act(() => {
      dialogSwitch?.click();
    });
    expect(window.localStorage.getItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY)).toBe('true');
    expect(searchBtn?.getAttribute('aria-keyshortcuts')).toBe('/ Meta+K Control+K');
  });

  it('omits the keyboard preferences group in TopBarAccountMenu when setSingleKeyShortcutsEnabled is omitted', () => {
    const dropdownRef: React.RefObject<HTMLElement | null> = { current: null };
    const dom = mount(
      <MemoryRouter>
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialReadings={EMPTY_READINGS}
        >
          <TopBarAccountMenu
            disclosureMenuId="menu-no-shortcuts"
            accountDropdownRef={dropdownRef}
            pathname="/"
            isSignedInMember={false}
            isInviteViewer={false}
            showInviteSignIn={false}
            canShowTopBarShare={false}
            isShareableSubpage={false}
            memberLabel="Guest"
            session={null}
            capabilities={{
              canEdit: false,
              canManageSite: false,
              canUploadMedia: false,
              hasRevisionHistory: false,
              hasTalk: false,
            }}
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
        </ArchiveDataProvider>
      </MemoryRouter>
    );

    expect(dom.querySelector('button[role="switch"]')).toBeNull();
  });

  it('gates unmodified T/M/K in GlobalSearchModal when disabled while keeping Alt+T/M/K, Arrow keys, and Enter active and showing Alt+ hints', () => {
    window.localStorage.setItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY, 'false');

    const dom = mount(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialReadings={EMPTY_READINGS}
        >
          <ArchiveUiProvider>
            <SearchHarness />
          </ArchiveUiProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );

    act(() => {
      dom.querySelector<HTMLButtonElement>('[data-testid="open"]')?.click();
    });

    const input = dom.querySelector<HTMLInputElement>('input[role="combobox"]');
    expect(input).not.toBeNull();

    // Type "Sidney"
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, 'Sidney');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Preview panel shows Alt+T instead of bare T
    const previewKbds = [...dom.querySelectorAll('.global-search-preview-action-btn kbd')].map(
      (k) => k.textContent
    );
    expect(previewKbds).toContain('Enter');
    expect(previewKbds).toContain('Alt+T');
    expect(previewKbds).not.toContain('T');

    // Blur input so bare 't' would normally fire when enabled
    act(() => {
      input?.blur();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }));
    });
    expect(dom.querySelector('[data-testid="loc"]')?.textContent).toBe('/');

    // Alt+T still navigates
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', altKey: true }));
    });
    expect(dom.querySelector('[data-testid="loc"]')?.textContent).toContain('/tree');

    // Reopen, search again, and verify Enter still works
    act(() => {
      dom.querySelector<HTMLButtonElement>('[data-testid="open"]')?.click();
    });
    const input2 = dom.querySelector<HTMLInputElement>('input[role="combobox"]');
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input2, 'Sidney');
      input2?.dispatchEvent(new Event('input', { bubbles: true }));
      input2?.focus();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    expect(dom.querySelector('[data-testid="loc"]')?.textContent).toBe('/person/sidney-jones');
  });

  it('gates +, =, -, _, 0, 1 in useTreeCanvasInteractions when disabled while keeping arrow-key panning active', () => {
    window.localStorage.setItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY, 'false');

    const handleDiagramZoomBy = vi.fn();
    const handleDiagramResetZoom = vi.fn();
    const animateFitToViewport = vi.fn();
    const animateToTransform = vi.fn();

    mount(
      <ArchiveDataProvider
        siteConfig={SITE_CONFIG}
        initialBundle={TEST_BUNDLE}
        initialReadings={EMPTY_READINGS}
      >
        <ArchiveUiProvider>
          <TreeHarness
            handleDiagramZoomBy={handleDiagramZoomBy}
            handleDiagramResetZoom={handleDiagramResetZoom}
            animateFitToViewport={animateFitToViewport}
            animateToTransform={animateToTransform}
          />
        </ArchiveUiProvider>
      </ArchiveDataProvider>
    );

    for (const key of ['+', '=', '-', '_', '0', '1']) {
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key }));
      });
    }
    expect(handleDiagramZoomBy).not.toHaveBeenCalled();
    expect(handleDiagramResetZoom).not.toHaveBeenCalled();
    expect(animateFitToViewport).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    });
    expect(animateToTransform).toHaveBeenCalledTimes(1);
  });

  it('gates single-key shortcuts in ArchivalLightbox and dispatchLightboxKeyDown while keeping Escape/arrows active and safely rendering outside ArchiveUiProvider', () => {
    const callbacks = {
      onClose: vi.fn(),
      applyZoom: vi.fn(),
      applyPan: vi.fn(),
      onResetAll: vi.fn(),
      onRotate: vi.fn(),
      onToggleDrawer: vi.fn(),
      onToggleQuiet: vi.fn(),
      onToggleRuler: vi.fn(),
      onSelectQuadrant: vi.fn(),
      handlePrev: vi.fn(),
      handleNext: vi.fn(),
    };

    const makeKeyEvent = (key: string): React.KeyboardEvent<HTMLDialogElement> =>
      ({
        key,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        target: document.createElement('div'),
        preventDefault: vi.fn(),
      }) as unknown as React.KeyboardEvent<HTMLDialogElement>;

    // Single-key shortcuts disabled at zoom=2
    const blockedKeys = ['[', ']', 'i', 'I', 'l', 'L', '+', '=', '-', '_', '0', 'r', 'R', 'g', 'G'];
    for (const q of LIGHTBOX_QUADRANTS) {
      blockedKeys.push(q.key);
    }
    for (const key of blockedKeys) {
      dispatchLightboxKeyDown({
        event: makeKeyEvent(key),
        dialog: null,
        zoom: 2,
        isZoomable: true,
        singleKeyShortcutsEnabled: false,
        ...callbacks,
      });
    }
    expect(callbacks.handlePrev).not.toHaveBeenCalled();
    expect(callbacks.handleNext).not.toHaveBeenCalled();
    expect(callbacks.onToggleDrawer).not.toHaveBeenCalled();
    expect(callbacks.onToggleQuiet).not.toHaveBeenCalled();
    expect(callbacks.applyZoom).not.toHaveBeenCalled();
    expect(callbacks.onResetAll).not.toHaveBeenCalled();
    expect(callbacks.onRotate).not.toHaveBeenCalled();
    expect(callbacks.onToggleRuler).not.toHaveBeenCalled();
    expect(callbacks.onSelectQuadrant).not.toHaveBeenCalled();

    // Arrow panning at zoom=2 still works
    dispatchLightboxKeyDown({
      event: makeKeyEvent('ArrowRight'),
      dialog: null,
      zoom: 2,
      isZoomable: true,
      singleKeyShortcutsEnabled: false,
      ...callbacks,
    });
    expect(callbacks.applyPan).toHaveBeenCalledTimes(1);

    // Escape resets zoom at zoom=2
    dispatchLightboxKeyDown({
      event: makeKeyEvent('Escape'),
      dialog: null,
      zoom: 2,
      isZoomable: true,
      singleKeyShortcutsEnabled: false,
      ...callbacks,
    });
    expect(callbacks.applyZoom).toHaveBeenCalledWith(1);

    // ArrowLeft / ArrowRight navigate at zoom=1
    dispatchLightboxKeyDown({
      event: makeKeyEvent('ArrowRight'),
      dialog: null,
      zoom: 1,
      isZoomable: true,
      singleKeyShortcutsEnabled: false,
      ...callbacks,
    });
    expect(callbacks.handleNext).toHaveBeenCalledTimes(1);

    // Safe to render ArchivalLightbox outside ArchiveUiProvider
    const onChangeIndex = vi.fn();
    const standaloneDom = mount(
      <ArchivalLightbox
        items={LIGHTBOX_ITEMS}
        activeIndex={0}
        onClose={() => {}}
        onChangeIndex={onChangeIndex}
      />
    );
    expect(standaloneDom.querySelector('dialog')).not.toBeNull();
    act(() => {
      root?.unmount();
      root = null;
    });
    standaloneDom.remove();
    container = null;

    // Inside ArchiveUiProvider with preference off, LightboxFolioDrawer notes disabled state when zoomed
    window.localStorage.setItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY, 'false');
    const dom = mount(
      <ArchiveDataProvider
        siteConfig={SITE_CONFIG}
        initialBundle={TEST_BUNDLE}
        initialReadings={EMPTY_READINGS}
      >
        <ArchiveUiProvider>
          <ArchivalLightbox
            items={LIGHTBOX_ITEMS}
            activeIndex={0}
            onClose={() => {}}
            onChangeIndex={onChangeIndex}
          />
        </ArchiveUiProvider>
      </ArchiveDataProvider>
    );

    const zoomInBtn = dom.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]');
    const infoBtn = dom.querySelector<HTMLButtonElement>(
      'button[aria-label*="details"], button[aria-label*="Details"], button[aria-label*="folio"]'
    );
    act(() => {
      zoomInBtn?.click();
      infoBtn?.click();
    });
    if (!dom.textContent?.includes('3×3 Loupe Quadrant')) {
      const toggleBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        /details|info/i.test(b.textContent ?? '')
      );
      act(() => {
        toggleBtn?.click();
      });
    }
    expect(dom.textContent).toContain('3×3 Loupe Quadrant (Single-key shortcuts off)');
  });

  it('never intercepts Ctrl+C or Cmd+C in StoryPlayerPage and gates unmodified c on singleKeyShortcutsEnabled while keeping Space and arrows active', async () => {
    const storiesPlugin = createStoriesUiPlugin({
      client: createStaticStoriesClient({ stories: [SAMPLE_DOC_STORY] }),
    });

    const dom = mount(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        initialBundle={TEST_BUNDLE}
        initialReadings={EMPTY_READINGS}
        plugins={[storiesPlugin]}
        initialEntries={['/stories/harbor-story']}
      />
    );

    await waitForCondition(() => Boolean(dom.textContent?.includes('Beat 1')));

    const getCaptionsBtn = (): HTMLButtonElement | undefined =>
      [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        /captions/i.test(b.getAttribute('aria-label') ?? b.textContent ?? '')
      );

    expect(getCaptionsBtn()?.getAttribute('aria-pressed')).toBe('true');

    // Ctrl+C and Cmd+C must NEVER call preventDefault() or toggle captions (even when shortcuts are enabled)
    const ctrlC = new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, cancelable: true });
    act(() => {
      window.dispatchEvent(ctrlC);
    });
    expect(ctrlC.defaultPrevented).toBe(false);
    expect(getCaptionsBtn()?.getAttribute('aria-pressed')).toBe('true');

    const cmdC = new KeyboardEvent('keydown', { key: 'c', metaKey: true, cancelable: true });
    act(() => {
      window.dispatchEvent(cmdC);
    });
    expect(cmdC.defaultPrevented).toBe(false);
    expect(getCaptionsBtn()?.getAttribute('aria-pressed')).toBe('true');

    // Unmodified 'c' toggles captions when enabled
    const bareC = new KeyboardEvent('keydown', { key: 'c', cancelable: true });
    act(() => {
      window.dispatchEvent(bareC);
    });
    expect(bareC.defaultPrevented).toBe(true);
    expect(getCaptionsBtn()?.getAttribute('aria-pressed')).toBe('false');

    // Disable single-key shortcuts via cross-tab storage event
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: SINGLE_KEY_SHORTCUTS_STORAGE_KEY, newValue: 'false' })
      );
    });

    // Unmodified 'c' is now gated
    const gatedC = new KeyboardEvent('keydown', { key: 'c', cancelable: true });
    act(() => {
      window.dispatchEvent(gatedC);
    });
    expect(gatedC.defaultPrevented).toBe(false);
    expect(getCaptionsBtn()?.getAttribute('aria-pressed')).toBe('false');

    // ArrowRight still advances beat and Space still toggles play
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }));
    });
    expect(dom.textContent).toContain('Beat 2');

    const spaceEv = new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true });
    act(() => {
      window.dispatchEvent(spaceEv);
    });
    expect(spaceEv.defaultPrevented).toBe(true);
  });

  it('wraps Shift+Tab focus from KeyboardShortcutsDialog card and defaults cleanly outside ArchiveUiProvider', () => {
    const dom = mount(
      <ArchiveDataProvider
        siteConfig={SITE_CONFIG}
        initialBundle={TEST_BUNDLE}
        initialReadings={EMPTY_READINGS}
      >
        <ArchiveUiProvider>
          <OnboardingProvider>
            <StandaloneShortcutsTrigger />
          </OnboardingProvider>
        </ArchiveUiProvider>
      </ArchiveDataProvider>
    );

    const openBtn = dom.querySelector<HTMLButtonElement>('[data-testid="open-shortcuts"]');
    act(() => {
      openBtn?.click();
    });

    const dialog = dom.querySelector<HTMLDialogElement>('dialog');
    expect(dialog).not.toBeNull();
    const card = dialog?.querySelector<HTMLDivElement>('[tabindex="-1"]');
    expect(card).not.toBeNull();

    // Non-Tab key does not preventDefault
    const otherKey = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    act(() => {
      dialog?.dispatchEvent(otherKey);
    });
    expect(otherKey.defaultPrevented).toBe(false);

    // Shift+Tab when card is focused wraps focus to last focusable control
    act(() => {
      card?.focus();
    });
    const shiftTab = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      dialog?.dispatchEvent(shiftTab);
    });
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(document.activeElement?.tagName).toBe('BUTTON');
  });
});
