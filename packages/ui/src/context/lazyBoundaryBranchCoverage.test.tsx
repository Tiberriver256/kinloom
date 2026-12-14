/** @vitest-environment jsdom */
import {
  type ArchiveDataSource,
  type ArchiveSessionState,
  getBuiltinModuleChangelogs,
  type MediaItem,
} from '@kinloom/core';
import type React from 'react';
import { act, createRef, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isSameOriginAudioUrl,
  playSequentialAudioUrls,
  playSingleAudioUrl,
  playTokenAudioUrls,
  stopActivePronunciation,
  stopPronunciationIfOwner,
} from '../browser/pronunciationPlayback.js';
import { ArchivalLightbox } from '../components/ArchivalLightbox.js';
import {
  formatGpsEvidenceBasis,
  formatGpsSummaryLabel,
  formatTombstoneCaption,
} from '../components/atoms/sourceCitation/citationFormatters.js';
import { KeyboardShortcutsDialog } from '../components/GuideOverlays.js';
import {
  handleTutorialDialogKeyDown,
  handleTutorialRailKeyDown,
  isStepKeyInteractiveElement,
  resolveTutorialModalDerivedState,
} from '../components/tutorials/TutorialModalParts.js';
import {
  clearContinuationWindows,
  evaluateContinuationMatch,
  formatContinuationElapsed,
  isContinuationWindowActive,
  readContinuationWindow,
  readLatestAuthorContinuation,
  recordContinuationSave,
} from '../components/wiki/entityForms/continuationWindow.js';
import {
  buildGuestPreviewUrl,
  dismissInviteBannerForGuestPreview,
  formatGuestPassCaption,
  resolveGateLeadCopy,
  resolveInviteRouteContext,
  resolvePrivateGateDestinationCopy,
  useInvitePreview,
} from '../components/wiki/privateArchiveGateHelpers.js';
import { useHorizontalScrollFade } from '../hooks/useHorizontalScrollFade.js';
import {
  buildOnboardingStorageKey,
  parseStoredOnboardingState,
  parseUserOnboardingStateValue,
  resolveOnboardingSignalStepId,
} from '../lib/onboardingStorage.js';
import type { ResolvedTutorialCatalog } from '../lib/tutorialModel.js';
import { MapEmptyCanvasOverlay, MapErrorShell, MapLoadingShell } from '../pages/map/MapStatusShells.js';
import { PersonMediaLightboxHeader } from '../pages/person/PersonMediaLightboxHeader.js';
import {
  formatMediaDateEdtf,
  isZoomableImageMedia,
  resolveActiveLightboxMedia,
  useLightboxKeyboardNav,
  useLightboxScrollLock,
  useLightboxSwipe,
} from '../pages/person/usePersonMediaLightbox.js';
import {
  attachMobileYearSheetScrollLock,
  attachMoreYearsDismissListeners,
  attachStickyScrubberObserver,
  computeAvailableErasInYear,
  computeSliderYearFromClientX,
  findAdjacentAnchorYears,
} from '../pages/time/timePageDomHelpers.js';
import {
  buildCategoryMonthlyBars,
  composeCostItemNotes,
  formatTabularUtcDate,
  parseCostItemMetadata,
  validateSafeHttpsReceiptUrl,
} from '../plugins/openFinance/receiptNotesHelper.js';
import { KinloomPluginProvider } from '../plugins/PluginContext.js';
import { ArchiveDataProvider, useArchiveData } from './ArchiveDataContext.js';
import { ArchiveUiProvider } from './ArchiveUiContext.js';
import { createAuthSessionController } from './authActorRuntime.js';
import { OnboardingProvider, useOnboarding } from './OnboardingContext.js';
import { useOnboardingPersistence } from './useOnboardingPersistence.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mountedRoots: Array<{ root: Root; host: HTMLDivElement }> = [];

function mount(node: React.ReactElement): {
  host: HTMLDivElement;
  rerender: (next: React.ReactElement) => Promise<void>;
} {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mountedRoots.push({ root, host });
  act(() => {
    root.render(node);
  });
  return {
    host,
    rerender: async (next: React.ReactElement) => {
      await act(async () => {
        root.render(next);
      });
    },
  };
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for lazy boundary.`);
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
}

afterEach(() => {
  while (mountedRoots.length > 0) {
    const entry = mountedRoots.pop();
    if (entry) {
      act(() => {
        entry.root.unmount();
      });
      entry.host.remove();
    }
  }
  window.localStorage.clear();
  window.sessionStorage.clear();
  clearContinuationWindows();
  vi.restoreAllMocks();
});

function makeMinimalDataSource(overrides: Partial<ArchiveDataSource> = {}): ArchiveDataSource {
  return {
    loadArchive: vi.fn(async () => ({
      notModified: false,
      bundle: {
        people: [],
        places: [],
        sources: [],
        citations: [],
        events: [],
        media: [],
        stories: [],
        notes: [],
        links: [],
        groups: [],
        tags: [],
      },
    })),
    loadReadings: vi.fn(async () => ({ documents: {} })),
    ...overrides,
  } as unknown as ArchiveDataSource;
}

const SAMPLE_MEDIA: MediaItem = {
  id: 'media-1',
  kind: 'portrait',
  file: 'photos/sidney.jpg',
  title: 'Sidney Jones portrait',
  caption: 'Studio portrait',
  date_edtf: '1920/1925',
  person_ids: ['p1'],
  place_ids: [],
  source_ids: [],
} as unknown as MediaItem;

describe('onboardingStorage branch coverage', () => {
  it('validates all malformed and valid onboarding state shapes', () => {
    expect(buildOnboardingStorageKey('   ')).toBe('kinloom.onboarding.v1:default');
    expect(buildOnboardingStorageKey('https://archive.example.com')).toBe(
      'kinloom.onboarding.v1:https://archive.example.com'
    );
    expect(resolveOnboardingSignalStepId('tree_focus', 'viewer')).toBe('core:viewer:open-tree');
    expect(resolveOnboardingSignalStepId('admin_invite_created', 'viewer')).toBeNull();

    expect(parseStoredOnboardingState(null)).toBeNull();
    expect(parseStoredOnboardingState('')).toBeNull();
    expect(parseStoredOnboardingState('{invalid json')).toBeNull();

    expect(parseUserOnboardingStateValue(null)).toBeNull();
    expect(parseUserOnboardingStateValue('str')).toBeNull();
    expect(parseUserOnboardingStateValue([])).toBeNull();
    expect(parseUserOnboardingStateValue({ schema_version: 0 })).toBeNull();
    expect(parseUserOnboardingStateValue({ schema_version: 1.5 })).toBeNull();
    expect(parseUserOnboardingStateValue({ schema_version: '1' })).toBeNull();
    expect(parseUserOnboardingStateValue({ checklist_visibility: 'bogus' })).toBeNull();
    expect(parseUserOnboardingStateValue({ completed_step_ids: 'not-array' })).toBeNull();
    expect(parseUserOnboardingStateValue({ completed_step_ids: [123] })).toBeNull();
    expect(parseUserOnboardingStateValue({ completed_step_ids: ['   '] })).toBeNull();
    expect(parseUserOnboardingStateValue({ completed_step_ids: ['a'.repeat(121)] })).toBeNull();
    expect(parseUserOnboardingStateValue({ skipped_step_ids: 'bad' })).toBeNull();
    expect(parseUserOnboardingStateValue({ completed_chapter_ids: 'bad' })).toBeNull();
    expect(parseUserOnboardingStateValue({ tutorial_modal_dismissed_at: '' })).toBeNull();
    expect(parseUserOnboardingStateValue({ tutorial_modal_dismissed_at: 42 })).toBeNull();
    expect(parseUserOnboardingStateValue({ checklist_dismissed_at: '' })).toBeNull();
    expect(parseUserOnboardingStateValue({ last_seen_version: '' })).toBeNull();
    expect(parseUserOnboardingStateValue({ last_seen_version: 'x'.repeat(65) })).toBeNull();
    expect(parseUserOnboardingStateValue({ updated_at: '' })).toBeNull();

    const valid = parseStoredOnboardingState(
      JSON.stringify({
        schema_version: 2,
        checklist_visibility: 'open',
        completed_step_ids: [' core:viewer:open-tree '],
        skipped_step_ids: ['core:viewer:read-dossier'],
        completed_chapter_ids: ['core:orientation'],
        tutorial_modal_dismissed_at: '2026-01-01T00:00:00Z',
        checklist_dismissed_at: null,
        last_seen_version: '0.135.0',
        updated_at: '2026-01-02T00:00:00Z',
      })
    );
    expect(valid).toEqual({
      schema_version: 2,
      checklist_visibility: 'open',
      completed_step_ids: ['core:viewer:open-tree'],
      skipped_step_ids: ['core:viewer:read-dossier'],
      completed_chapter_ids: ['core:orientation'],
      tutorial_modal_dismissed_at: '2026-01-01T00:00:00Z',
      checklist_dismissed_at: null,
      last_seen_version: '0.135.0',
      updated_at: '2026-01-02T00:00:00Z',
    });
  });
});

describe('authActorRuntime and AuthCapableArchiveDataProvider branch coverage', () => {
  it('handles syncDataSource, syncSessionProp, syncCapabilitiesOverride, refreshSession, and revocation cache clear', async () => {
    const clearCachedArchiveState = vi.fn();
    let currentSession: ArchiveSessionState = {
      authenticated: true,
      principal_kind: 'user',
      role: 'editor',
      email: 'alex@example.com',
    };
    const dsWithSession = makeMinimalDataSource({
      getSession: vi.fn(async () => ({
        session: currentSession,
        capabilities: {
          canReadArchive: true,
          canEdit: true,
          canUploadMedia: true,
          hasRevisionHistory: true,
          hasTalk: true,
          canManageSite: false,
        },
      })),
      logout: vi.fn(async () => undefined),
    });
    const dsWithoutSession = makeMinimalDataSource({
      logout: vi.fn(async () => undefined),
    });
    const latest = {
      resolvedDataSource: dsWithSession,
      sessionProp: currentSession as ArchiveSessionState | null | undefined,
      clearCachedArchiveState,
    };
    const changes: unknown[] = [];
    const controller = createAuthSessionController({
      input: {
        dataSource: dsWithSession,
        initialSession: currentSession,
        hasExplicitSession: true,
        capabilitiesOverride: undefined,
      },
      initialPrincipalKind: 'user',
      getLatestProps: () => latest,
      onStateChange: (next) => {
        changes.push(next);
      },
    });

    await controller.refreshSession(dsWithoutSession);

    latest.sessionProp = undefined;
    controller.syncDataSource(dsWithSession, false);
    controller.syncCapabilitiesOverride({ canEdit: true });
    controller.syncSessionProp(true, currentSession, dsWithSession);
    controller.syncSessionProp(false, null, dsWithSession);
    await controller.refreshSession(dsWithSession);

    currentSession = { authenticated: false, principal_kind: 'anonymous' };
    await controller.refreshSession(dsWithSession);
    expect(clearCachedArchiveState).toHaveBeenCalled();

    controller.signOut();
    controller.stop();
    expect(changes.length).toBeGreaterThan(0);
  });

  it('exercises AuthCapableArchiveDataProvider prop transitions, refreshSession, and signOut', async () => {
    const getSession = vi.fn(async () => ({
      session: {
        authenticated: true,
        principal_kind: 'user' as const,
        role: 'editor' as const,
        email: 'alex@example.com',
      },
      capabilities: {
        canReadArchive: true,
        canEdit: true,
        canUploadMedia: true,
        hasRevisionHistory: true,
        hasTalk: true,
        canManageSite: false,
      },
    }));
    const logout = vi.fn(async () => undefined);
    const ds1 = makeMinimalDataSource({
      getSession,
      logout,
      requestMagicLink: vi.fn(async () => ({ sent: true })),
    });
    const ds2 = makeMinimalDataSource({ logout });

    const ctxRef: { current: ReturnType<typeof useArchiveData> | null } = { current: null };

    const { rerender } = mount(
      <ArchiveDataProvider dataSource={ds1} siteConfig={{ title: 'Test Archive' } as never}>
        <ArchiveDataProbe ctxRef={ctxRef} />
      </ArchiveDataProvider>
    );
    await waitForCondition(() => ctxRef.current !== null);

    act(() => {
      ctxRef.current?.signOut();
    });
    await flushMicrotasks(6);

    await rerender(
      <ArchiveDataProvider
        dataSource={ds2}
        session={{ authenticated: false, principal_kind: 'anonymous' }}
        capabilities={{ canReadArchive: true }}
        siteConfig={{ title: 'Test Archive' } as never}
      >
        <ArchiveDataProbe ctxRef={ctxRef} />
      </ArchiveDataProvider>
    );

    await act(async () => {
      await ctxRef.current?.refreshSession();
    });
    act(() => {
      ctxRef.current?.signOut();
    });
    expect(ctxRef.current).not.toBeNull();
  });
});

const ArchiveDataProbe: React.FC<{
  ctxRef: { current: ReturnType<typeof useArchiveData> | null };
}> = ({ ctxRef }) => {
  const ctx = useArchiveData();
  ctxRef.current = ctx;
  return <span data-testid="role">{ctx.session?.principal_kind ?? 'hydrating'}</span>;
};

const OnboardingPersistenceHarness: React.FC<{
  isAuth: boolean;
  email: string | null;
  ds: ArchiveDataSource;
  apiRef: { current: ReturnType<typeof useOnboardingPersistence> | null };
}> = ({ isAuth, email, ds, apiRef }) => {
  const api = useOnboardingPersistence({
    isAuthenticatedUser: isAuth,
    sessionEmail: email,
    dataSource: ds,
    role: 'viewer',
  });
  apiRef.current = api;
  return <span data-testid="hydrated">{String(api.hydrated)}</span>;
};

const BadOnboardingConsumer: React.FC = () => {
  useOnboarding();
  return null;
};

const OnboardingShortcutsProbe: React.FC<{
  apiRef: { current: ReturnType<typeof useOnboarding> | null };
}> = ({ apiRef }) => {
  apiRef.current = useOnboarding();
  return <KeyboardShortcutsDialog />;
};

describe('useOnboardingPersistence and OnboardingContext branch coverage', () => {
  it('covers authenticated hydration failure, update failure, storage errors, and all action guards', async () => {
    const getOnboardingState = vi.fn(async () => {
      throw new Error('network down');
    });
    const updateOnboardingState = vi.fn(async () => {
      throw new Error('save failed');
    });
    const ds = makeMinimalDataSource({
      getOnboardingState,
      updateOnboardingState,
    });

    const apiRef: { current: ReturnType<typeof useOnboardingPersistence> | null } = { current: null };

    const { host, rerender } = mount(
      <OnboardingPersistenceHarness isAuth={true} email="alex@example.com" ds={ds} apiRef={apiRef} />
    );
    await flushMicrotasks(6);
    expect(host.querySelector('[data-testid="hydrated"]')?.textContent).toBe('true');

    act(() => {
      apiRef.current?.completeStep('   ');
      apiRef.current?.completeStep('core:viewer:open-tree');
      apiRef.current?.completeStep('core:viewer:open-tree');
      apiRef.current?.skipStep('   ');
      apiRef.current?.skipStep('core:viewer:open-tree');
      apiRef.current?.skipStep('core:viewer:read-dossier');
      apiRef.current?.skipStep('core:viewer:read-dossier');
      apiRef.current?.completeChapter('   ');
      apiRef.current?.completeChapter('core:orientation');
      apiRef.current?.completeChapter('core:orientation');
      apiRef.current?.recordSignal('admin_invite_created');
      apiRef.current?.recordSignal('person_visit');
      apiRef.current?.setChecklistVisibility('collapsed');
      apiRef.current?.setChecklistVisibility('open');
      apiRef.current?.setChecklistVisibility('collapsed');
      apiRef.current?.setChecklistVisibility('dismissed');
      apiRef.current?.dismissChecklist();
      apiRef.current?.reopenChecklist();
      apiRef.current?.dismissTutorialModal();
      apiRef.current?.resetProgress();
    });
    expect(updateOnboardingState).toHaveBeenCalled();

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await rerender(<OnboardingPersistenceHarness isAuth={false} email={null} ds={ds} apiRef={apiRef} />);
    act(() => {
      apiRef.current?.completeStep('core:viewer:open-tree');
    });
  });

  it('covers OnboardingProvider outside-provider throw and KeyboardShortcutsDialog', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => mount(<BadOnboardingConsumer />)).toThrow(
      'useOnboarding must be used inside OnboardingProvider'
    );
    errSpy.mockRestore();

    const onboardingApiRef: { current: ReturnType<typeof useOnboarding> | null } = { current: null };

    const ds = makeMinimalDataSource();
    const { host } = mount(
      <ArchiveDataProvider dataSource={ds} siteConfig={{ title: 'Test' } as never}>
        <KinloomPluginProvider plugins={[]}>
          <ArchiveUiProvider>
            <OnboardingProvider>
              <OnboardingShortcutsProbe apiRef={onboardingApiRef} />
            </OnboardingProvider>
          </ArchiveUiProvider>
        </KinloomPluginProvider>
      </ArchiveDataProvider>
    );

    act(() => {
      onboardingApiRef.current?.openShortcutsDialog();
    });
    expect(host.textContent).toContain('Keyboard Shortcuts');

    const dialog = host.querySelector('dialog') as HTMLDialogElement;
    const card = dialog.querySelector('[tabindex="-1"]') as HTMLElement;
    card.focus();
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    });
    const closeBtn = host.querySelector('button') as HTMLButtonElement;
    act(() => {
      closeBtn.click();
    });
    expect(host.querySelector('dialog')).toBeNull();
  });
});

describe('TutorialModalParts branch coverage', () => {
  it('covers isStepKeyInteractiveElement, handleTutorialDialogKeyDown, resolveTutorialModalDerivedState, and handleTutorialRailKeyDown', () => {
    expect(isStepKeyInteractiveElement(null)).toBe(false);
    expect(isStepKeyInteractiveElement(document.createElement('textarea'))).toBe(true);
    expect(isStepKeyInteractiveElement(document.createElement('select'))).toBe(true);
    expect(isStepKeyInteractiveElement(document.createElement('video'))).toBe(true);
    expect(isStepKeyInteractiveElement(document.createElement('audio'))).toBe(true);
    const textInput = document.createElement('input');
    textInput.type = 'text';
    expect(isStepKeyInteractiveElement(textInput)).toBe(true);
    const cbInput = document.createElement('input');
    cbInput.type = 'checkbox';
    expect(isStepKeyInteractiveElement(cbInput)).toBe(false);
    expect(isStepKeyInteractiveElement(document.createElement('div'))).toBeFalsy();

    const dialog = document.createElement('dialog');
    dialog.open = true;
    const shell = document.createElement('div');
    shell.tabIndex = -1;
    const btn = document.createElement('button');
    dialog.appendChild(shell);
    dialog.appendChild(btn);
    document.body.appendChild(dialog);
    shell.focus();

    const setStepIndex = vi.fn();
    handleTutorialDialogKeyDown({
      event: new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }),
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    expect(document.activeElement).toBe(btn);

    handleTutorialDialogKeyDown({
      event: new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true }),
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    handleTutorialDialogKeyDown({
      event: new KeyboardEvent('keydown', { key: 'Enter' }),
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    handleTutorialDialogKeyDown({
      event: new KeyboardEvent('keydown', { key: 'ArrowRight' }),
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    handleTutorialDialogKeyDown({
      event: new KeyboardEvent('keydown', { key: 'ArrowLeft' }),
      dialog,
      shellEl: shell,
      clampedStepIndex: 1,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    expect(setStepIndex).toHaveBeenCalledTimes(2);
    dialog.remove();

    const emptyDerived = resolveTutorialModalDerivedState({
      catalog: undefined,
      selectedChapterId: null,
      stepIndex: 0,
      completedSet: new Set(),
      reducedMotionOverride: true,
      mediaBaseUrl: undefined,
      baseUrl: '/',
      stageModeOverride: null,
    });
    expect(emptyDerived.activeChapter).toBeNull();
    expect(emptyDerived.effectiveMediaKind).toBe('card-only');

    const chapter = {
      id: 'ch1',
      title: 'Chapter 1',
      steps: [{ id: 's1', title: 'Step 1', body: 'Body', media: { poster: 'p.png' } }],
    };
    const catalog = {
      role: 'viewer',
      coreChapters: [chapter],
      pluginChapters: [],
      chapters: [chapter],
      completedCount: 1,
      totalCount: 1,
      firstIncompleteChapterId: null,
    } as unknown as ResolvedTutorialCatalog;
    const overridden = resolveTutorialModalDerivedState({
      catalog,
      selectedChapterId: 'ch1',
      stepIndex: 5,
      completedSet: new Set(['ch1']),
      reducedMotionOverride: true,
      mediaBaseUrl: '/media',
      baseUrl: '/',
      stageModeOverride: { key: 'ch1:s1', kind: 'video' },
    });
    expect(overridden.effectiveMediaKind).toBe('video');
    expect(overridden.isChapterComplete).toBe(true);
    expect(overridden.isLastStep).toBe(true);

    const onSelectChapter = vi.fn();
    const b1 = document.createElement('button');
    handleTutorialRailKeyDown({
      event: { key: 'Enter', preventDefault: vi.fn() } as unknown as React.KeyboardEvent<HTMLButtonElement>,
      flatIndex: 0,
      chapters: [chapter as never],
      railButtons: [b1],
      onSelectChapter,
    });
    handleTutorialRailKeyDown({
      event: {
        key: 'ArrowDown',
        preventDefault: vi.fn(),
      } as unknown as React.KeyboardEvent<HTMLButtonElement>,
      flatIndex: 0,
      chapters: [],
      railButtons: [],
      onSelectChapter,
    });
    handleTutorialRailKeyDown({
      event: { key: 'ArrowUp', preventDefault: vi.fn() } as unknown as React.KeyboardEvent<HTMLButtonElement>,
      flatIndex: 0,
      chapters: [chapter as never],
      railButtons: [b1],
      onSelectChapter,
    });
    expect(onSelectChapter).toHaveBeenCalledWith('ch1');
  });
});

const LightboxHarness: React.FC<{
  isOpen: boolean;
  hasMedia: boolean;
  canZoom: boolean;
  isZoomed: boolean;
  galleryIndex: number | null;
  galleryCount: number;
  stepGallery: (dir: 'prev' | 'next') => void;
  onSetZoomedMediaId: (id: string | null) => void;
  onToggleZoom: () => void;
  onClose: () => void;
  swipeHandlersRef: { current: ReturnType<typeof useLightboxSwipe> | null };
}> = ({
  isOpen,
  hasMedia,
  canZoom,
  isZoomed,
  galleryIndex,
  galleryCount,
  stepGallery,
  onSetZoomedMediaId,
  onToggleZoom,
  onClose,
  swipeHandlersRef,
}) => {
  const closeBtnRef = createRef<HTMLButtonElement>();
  useLightboxScrollLock(isOpen);
  useLightboxKeyboardNav({
    isOpen,
    hasMedia,
    activeMediaId: hasMedia ? SAMPLE_MEDIA.id : null,
    canZoom,
    stepGallery,
    onSetZoomedMediaId,
  });
  const swipeHandlers = useLightboxSwipe({ enabled: isOpen, stepGallery });
  swipeHandlersRef.current = swipeHandlers;
  return (
    <div data-testid="swipe-area" {...swipeHandlers}>
      <PersonMediaLightboxHeader
        activeMedia={SAMPLE_MEDIA}
        galleryIndex={galleryIndex}
        galleryCount={galleryCount}
        canZoom={canZoom}
        isZoomed={isZoomed}
        closeBtnRef={closeBtnRef}
        onToggleZoom={onToggleZoom}
        onStepGallery={stepGallery}
        onClose={onClose}
      />
    </div>
  );
};

describe('usePersonMediaLightbox and PersonMediaLightboxHeader branch coverage', () => {
  it('covers pure helpers, scroll lock, keyboard nav, pointer swipe, and header rendering', async () => {
    expect(isZoomableImageMedia(SAMPLE_MEDIA)).toBe(true);
    expect(isZoomableImageMedia({ ...SAMPLE_MEDIA, kind: 'video_story' })).toBe(false);
    expect(isZoomableImageMedia({ ...SAMPLE_MEDIA, kind: 'audio_oral_history' })).toBe(false);
    expect(isZoomableImageMedia({ ...SAMPLE_MEDIA, file: 'doc.PDF' })).toBe(false);
    expect(formatMediaDateEdtf(' 1910/1920 ')).toBe('1910–1920');

    expect(resolveActiveLightboxMedia({ kind: 'closed' }, [SAMPLE_MEDIA])).toBeNull();
    expect(resolveActiveLightboxMedia({ kind: 'single', media: SAMPLE_MEDIA }, [])).toBe(SAMPLE_MEDIA);
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 0 }, [SAMPLE_MEDIA])).toBe(SAMPLE_MEDIA);
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 5 }, [SAMPLE_MEDIA])).toBeNull();

    const stepGallery = vi.fn();
    const onSetZoomedMediaId = vi.fn();
    const onToggleZoom = vi.fn();
    const onClose = vi.fn();

    const swipeHandlersRef: { current: ReturnType<typeof useLightboxSwipe> | null } = { current: null };
    const harnessProps = {
      stepGallery,
      onSetZoomedMediaId,
      onToggleZoom,
      onClose,
      swipeHandlersRef,
    };

    const { host, rerender } = mount(
      <LightboxHarness
        {...harnessProps}
        isOpen={true}
        hasMedia={true}
        canZoom={true}
        isZoomed={false}
        galleryIndex={0}
        galleryCount={2}
      />
    );

    act(() => {
      for (const key of ['ArrowRight', 'ArrowLeft', '+', '=', '-', '_', '0']) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key }));
      }
    });
    expect(stepGallery).toHaveBeenCalledWith('next');
    expect(stepGallery).toHaveBeenCalledWith('prev');
    expect(onSetZoomedMediaId).toHaveBeenCalledWith('media-1');
    expect(onSetZoomedMediaId).toHaveBeenCalledWith(null);

    const zoomBtn = host.querySelector('button[aria-label="Zoom in"]') as HTMLButtonElement;
    const prevBtn = host.querySelector('button[aria-label="Previous media item"]') as HTMLButtonElement;
    const nextBtn = host.querySelector('button[aria-label="Next media item"]') as HTMLButtonElement;
    const closeBtn = host.querySelectorAll('button')[3] as HTMLButtonElement;
    act(() => {
      zoomBtn.click();
      prevBtn.click();
      nextBtn.click();
      closeBtn.click();
    });
    expect(onToggleZoom).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    const swipeArea = host.querySelector('[data-testid="swipe-area"]') as HTMLDivElement;
    act(() => {
      swipeHandlersRef.current?.onPointerDown({
        pointerId: 1,
        clientX: 200,
        clientY: 100,
        target: swipeArea,
      } as unknown as React.PointerEvent<HTMLDivElement>);
      swipeHandlersRef.current?.onPointerUp({
        pointerId: 99,
        clientX: 50,
        clientY: 100,
      } as unknown as React.PointerEvent<HTMLDivElement>);
      swipeHandlersRef.current?.onPointerUp({
        pointerId: 1,
        clientX: 50,
        clientY: 100,
      } as unknown as React.PointerEvent<HTMLDivElement>);
      swipeHandlersRef.current?.onPointerDown({
        pointerId: 2,
        clientX: 200,
        clientY: 100,
        target: swipeArea,
      } as unknown as React.PointerEvent<HTMLDivElement>);
      swipeHandlersRef.current?.onPointerCancel({
        pointerId: 2,
      } as unknown as React.PointerEvent<HTMLDivElement>);
      swipeHandlersRef.current?.onPointerDown({
        pointerId: 3,
        clientX: 200,
        clientY: 100,
        target: closeBtn,
      } as unknown as React.PointerEvent<HTMLDivElement>);
    });

    await rerender(
      <LightboxHarness
        {...harnessProps}
        isOpen={false}
        hasMedia={false}
        canZoom={false}
        isZoomed={true}
        galleryIndex={null}
        galleryCount={1}
      />
    );
    act(() => {
      swipeHandlersRef.current?.onPointerDown({
        pointerId: 4,
        clientX: 200,
        clientY: 100,
        target: swipeArea,
      } as unknown as React.PointerEvent<HTMLDivElement>);
    });

    await rerender(
      <LightboxHarness
        {...harnessProps}
        isOpen={true}
        hasMedia={true}
        canZoom={true}
        isZoomed={true}
        galleryIndex={0}
        galleryCount={1}
      />
    );
    expect(host.querySelector('button[aria-label="Reset zoom"]')?.textContent).toBe('100%');
  });
});

const InvitePreviewProbe: React.FC<{ token: string | null; ds: ArchiveDataSource }> = ({ token, ds }) => {
  const { invitePreview, invitePreviewError, inviteLoading } = useInvitePreview(token, ds);
  return (
    <span data-testid="inv">
      {inviteLoading ? 'loading' : invitePreviewError ? 'error' : (invitePreview?.status ?? 'none')}
    </span>
  );
};

describe('privateArchiveGateHelpers branch coverage', () => {
  it('covers all destination route classes, lead copy variants, guest preview helpers, and useInvitePreview', async () => {
    expect(resolvePrivateGateDestinationCopy('/', 'Family Archive')).toBeNull();
    expect(resolvePrivateGateDestinationCopy('/person/sidney', 'Family Archive')).toContain('Family Archive');
    expect(resolvePrivateGateDestinationCopy('/person/sidney', '   ')).toBe(
      "Sign in to view this family member's page"
    );
    expect(resolvePrivateGateDestinationCopy('/stories/1', 'A')).toBe('Sign in to read this family story');
    expect(resolvePrivateGateDestinationCopy('/story/1', 'A')).toBe('Sign in to read this family story');
    expect(resolvePrivateGateDestinationCopy('/stories', 'A')).toBe('Sign in to read family stories');
    expect(resolvePrivateGateDestinationCopy('/changes', 'A')).toBe('Sign in to view Recent Changes');
    expect(resolvePrivateGateDestinationCopy('/place/p1', 'A')).toBe('Sign in to view this family place');
    expect(resolvePrivateGateDestinationCopy('/places', 'A')).toBe('Sign in to explore family places');
    expect(resolvePrivateGateDestinationCopy('/tree', 'A')).toBe('Sign in to explore the family tree');
    expect(resolvePrivateGateDestinationCopy('/time', 'A')).toBe('Sign in to explore the family timeline');
    expect(resolvePrivateGateDestinationCopy('/map', 'A')).toBe('Sign in to explore the family map');
    expect(resolvePrivateGateDestinationCopy('/kinship', 'A')).toBe(
      'Sign in to explore family relationships'
    );
    expect(resolvePrivateGateDestinationCopy('/evidence', 'A')).toBe(
      'Sign in to review family sources and evidence'
    );
    expect(resolvePrivateGateDestinationCopy('/admin', 'A')).toBe('Sign in to open archive administration');
    expect(resolvePrivateGateDestinationCopy('/unknown-route', 'A')).toBeNull();

    expect(resolveGateLeadCopy(true, true, true)).toBe('A relative shared this family archive with you.');
    expect(resolveGateLeadCopy(true, true, false)).toBe('A relative shared this family archive with you.');
    expect(resolveGateLeadCopy(true, false, true)).toBe('A relative shared this family archive with you.');
    expect(resolveGateLeadCopy(false, true, true)).toContain('invited family email');
    expect(resolveGateLeadCopy(false, true, false)).toContain('invited Google account');
    expect(resolveGateLeadCopy(false, false, true)).toContain('invited family email address');

    expect(formatGuestPassCaption(false, '2026-12-31T00:00:00Z')).toBe('Temporary guest pass');
    expect(formatGuestPassCaption(true, '2026-12-31T00:00:00Z')).toContain('expires');
    expect(formatGuestPassCaption(true, null)).toBe('Temporary guest pass');

    const dsDefault = makeMinimalDataSource();
    expect(buildGuestPreviewUrl(dsDefault, 'tok 1', '/')).toBe('/api/auth/invite/tok%201');
    expect(buildGuestPreviewUrl(dsDefault, 'tok1', '/tree')).toBe('/api/auth/invite/tok1?next=%2Ftree');

    const dsCustom = makeMinimalDataSource({
      getInviteGuestPreviewUrl: (t, n) => `/custom/${t}?n=${n}`,
    });
    expect(buildGuestPreviewUrl(dsCustom, 'tok1', '/tree')).toBe('/custom/tok1?n=/tree');

    expect(resolveInviteRouteContext('tok', '/tree')).toEqual({
      resolvedInviteToken: 'tok',
      resolvedNextPath: '/tree',
    });
    expect(resolveInviteRouteContext()).toEqual({
      resolvedInviteToken: null,
      resolvedNextPath: undefined,
    });

    dismissInviteBannerForGuestPreview('Guest');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('blocked');
    });
    dismissInviteBannerForGuestPreview(null);

    const { host, rerender } = mount(<InvitePreviewProbe token={null} ds={dsDefault} />);
    expect(host.querySelector('[data-testid="inv"]')?.textContent).toBe('none');

    await rerender(<InvitePreviewProbe token="tok-no-api" ds={dsDefault} />);
    expect(host.querySelector('[data-testid="inv"]')?.textContent).toBe('active');

    const dsOk = makeMinimalDataSource({
      previewInvite: vi.fn(async () => ({ status: 'active' as const, label: 'Cousin', expires_at: null })),
    });
    await rerender(<InvitePreviewProbe token="tok-ok" ds={dsOk} />);
    await flushMicrotasks(4);
    expect(host.querySelector('[data-testid="inv"]')?.textContent).toBe('active');

    const dsFail = makeMinimalDataSource({
      previewInvite: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    await rerender(<InvitePreviewProbe token="tok-fail" ds={dsFail} />);
    await flushMicrotasks(4);
    expect(host.querySelector('[data-testid="inv"]')?.textContent).toBe('error');
  });
});

describe('continuationWindow branch coverage', () => {
  it('covers storage read/write/expiry, match evaluation, continuation saves, and elapsed formatting', () => {
    const t0 = 1_700_000_000_000;
    expect(isContinuationWindowActive(null, t0)).toBe(false);
    expect(readContinuationWindow('', 'p1', t0)).toBeNull();
    expect(readContinuationWindow('a1', '', t0)).toBeNull();
    expect(readLatestAuthorContinuation('', t0)).toBeNull();

    window.sessionStorage.setItem('kinloom:continuation:a1::badjson', '{oops');
    window.sessionStorage.setItem('kinloom:continuation:a1::badshape', JSON.stringify({ authorId: 123 }));
    expect(readContinuationWindow('a1', 'badjson', t0)).toBeNull();
    expect(readContinuationWindow('a1', 'badshape', t0)).toBeNull();

    const first = recordContinuationSave({
      authorId: 'a1',
      primaryPersonId: 'p1',
      changeKind: 'fix',
      sourceKey: 's1',
      headline: 'Updated birth year',
      mode: 'separate',
      nowMs: t0,
    });
    expect(first.editCount).toBe(1);

    const second = recordContinuationSave({
      authorId: 'a1',
      primaryPersonId: 'p1',
      changeKind: 'fix',
      sourceKey: 's1',
      headline: '   ',
      mode: 'continue',
      nowMs: t0 + 5 * 60_000,
    });
    expect(second.editCount).toBe(2);
    expect(second.headline).toBe('Updated birth year');

    expect(
      evaluateContinuationMatch(null, { primaryPersonId: 'p1', changeKind: 'fix', sourceKey: 's1' }, t0)
    ).toEqual({ status: 'none' });
    expect(
      evaluateContinuationMatch(
        second,
        { primaryPersonId: 'p2', changeKind: 'fix', sourceKey: 's1' },
        t0 + 6 * 60_000
      )
    ).toEqual({ status: 'auto_split', splitReason: 'person' });
    expect(
      evaluateContinuationMatch(
        second,
        { primaryPersonId: 'p1', changeKind: 'addition', sourceKey: 's1' },
        t0 + 6 * 60_000
      )
    ).toEqual({ status: 'auto_split', splitReason: 'change_kind' });
    expect(
      evaluateContinuationMatch(
        second,
        { primaryPersonId: 'p1', changeKind: 'fix', sourceKey: 's2' },
        t0 + 6 * 60_000
      )
    ).toEqual({ status: 'auto_split', splitReason: 'source' });
    expect(
      evaluateContinuationMatch(
        second,
        { primaryPersonId: 'p1', changeKind: 'fix', sourceKey: 's1' },
        t0 + 6 * 60_000
      )
    ).toEqual({ status: 'continue' });

    recordContinuationSave({
      authorId: 'a1',
      primaryPersonId: 'p2',
      changeKind: 'fix',
      sourceKey: null,
      headline: 'Older edit',
      mode: 'separate',
      nowMs: t0 - 2 * 60 * 60_000,
    });
    expect(readLatestAuthorContinuation('a1', t0 + 10 * 60_000)?.primaryPersonId).toBe('p1');
    expect(readContinuationWindow('a1', 'p1', t0 + 2 * 60 * 60_000)).toBeNull();

    expect(formatContinuationElapsed(t0, t0 + 20_000)).toBe('moments ago');
    expect(formatContinuationElapsed(t0, t0 + 5 * 60_000)).toBe('5 min ago');

    clearContinuationWindows();
    expect(readLatestAuthorContinuation('a1', t0)).toBeNull();
  });
});

describe('citationFormatters and builtinModuleChangelogs branch coverage', () => {
  it('covers all GPS evidence basis tiers, summary labels, tombstone captions, and builtin changelogs', () => {
    expect(formatGpsEvidenceBasis('high', 'unverified')).toBe('Not Proved');
    expect(formatGpsEvidenceBasis('high', 'primary')).toBe('Direct evidence');
    expect(formatGpsEvidenceBasis('medium', 'primary')).toBe('Indirect evidence · Probable');
    expect(formatGpsEvidenceBasis('low', 'derivative')).toBe('Indirect evidence · Possible');
    expect(formatGpsEvidenceBasis(undefined, 'published')).toBe('Recorded evidence');

    expect(formatGpsSummaryLabel('Primary Published Indexes Index')).toBe(
      'Original Authored Derivatives Derivative'
    );
    expect(formatTombstoneCaption('Portrait 8x10” 5’.')).toBe('Portrait 8 × 10″ 5′');
    expect(formatTombstoneCaption('Portrait ca.')).toBe('Portrait ca.');
    expect(formatTombstoneCaption('First sentence. Second sentence.')).toBe(
      'First sentence. Second sentence.'
    );

    const defaultLogs = getBuiltinModuleChangelogs();
    expect(defaultLogs.length).toBeGreaterThan(0);
    const customLogs = getBuiltinModuleChangelogs({
      coreVersion: '1.0.0',
      serverVersion: '1.0.1',
      workerVersion: '1.0.2',
      uiVersion: '1.0.3',
      cliVersion: '1.0.4',
      tokensVersion: '1.0.5',
    });
    expect(customLogs.find((m) => m.id === '@kinloom/ui')?.current_version).toBe('1.0.3');
  });
});

const ScrollFadeHarness: React.FC<{ depsKey: string; empty?: boolean }> = ({ depsKey, empty }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useHorizontalScrollFade(ref, depsKey);
  return (
    <div ref={ref} data-testid="scroller">
      {!empty && (
        <>
          <span data-testid="first">A</span>
          <span data-testid="last">B</span>
        </>
      )}
    </div>
  );
};

describe('useHorizontalScrollFade and MapStatusShells branch coverage', () => {
  it('covers scroll-timeline and IntersectionObserver fallback branches', async () => {
    // 1. CSS.supports true + ResizeObserver present
    const origCss = globalThis.CSS;
    const origRO = globalThis.ResizeObserver;
    const origIO = globalThis.IntersectionObserver;
    const roRef: { current: (() => void) | null } = { current: null };
    (globalThis as unknown as { CSS: { supports: () => boolean } }).CSS = {
      supports: () => true,
    };
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      constructor(cb: () => void) {
        roRef.current = cb;
      }
      observe() {}
      disconnect() {}
    };

    const { rerender } = mount(<ScrollFadeHarness depsKey="k1" />);
    roRef.current?.();

    // 2. CSS.supports false + IntersectionObserver present
    const ioRef: {
      current: ((entries: Array<{ target: Element; intersectionRatio: number }>) => void) | null;
    } = { current: null };
    (globalThis as unknown as { CSS: { supports: () => boolean } }).CSS = {
      supports: () => false,
    };
    (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
      constructor(cb: (entries: Array<{ target: Element; intersectionRatio: number }>) => void) {
        ioRef.current = cb;
      }
      observe() {}
      disconnect() {}
    };

    await rerender(<ScrollFadeHarness depsKey="k2" />);
    const first = document.querySelector('[data-testid="first"]') as Element;
    const last = document.querySelector('[data-testid="last"]') as Element;
    ioRef.current?.([
      { target: first, intersectionRatio: 0.5 },
      { target: last, intersectionRatio: 1 },
    ]);

    // Empty scroller returns early
    await rerender(<ScrollFadeHarness depsKey="k3" empty={true} />);
    // Empty depsKey returns early
    await rerender(<ScrollFadeHarness depsKey="" />);

    (globalThis as unknown as { CSS: unknown }).CSS = origCss;
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = origRO;
    (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = origIO;
  });

  it('covers MapErrorShell, MapLoadingShell, and MapEmptyCanvasOverlay', () => {
    const openGuide = vi.fn();
    const ds = makeMinimalDataSource();
    const { host } = mount(
      <MemoryRouter>
        <ArchiveDataProvider dataSource={ds} siteConfig={{ site: { title: 'Test' } } as never}>
          <KinloomPluginProvider plugins={[]}>
            <ArchiveUiProvider>
              <MapErrorShell pageHeading="Map" error="Failed to fetch" />
              <MapLoadingShell pageHeading="Map" />
              <MapEmptyCanvasOverlay canEdit={true} onboarding={{ openGuide } as never} />
              <MapEmptyCanvasOverlay canEdit={false} onboarding={null} />
            </ArchiveUiProvider>
          </KinloomPluginProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );
    expect(host.textContent).toContain('Failed to fetch');
    expect(host.textContent).toContain('Add a place or event');
    expect(host.textContent).toContain('Browse People');
    const guideBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Open Map guide')
    );
    act(() => {
      guideBtn?.click();
    });
    expect(openGuide).toHaveBeenCalledWith('core-map-timeline');
  });
});

describe('ArchivalLightbox branch coverage', () => {
  it('exercises zoom, rotate, optical filter, ruler, keyboard shortcuts, and navigation', async () => {
    const onClose = vi.fn();
    const onChangeIndex = vi.fn();
    const items = [
      {
        id: 'scan-1',
        url: '/media/scan-1.jpg',
        title: 'Census page 1',
        alt: 'Census page 1',
        caption: '1900 Census',
        transcription: 'Line 1: Sidney Jones',
      },
      {
        id: 'scan-2',
        url: '/media/scan-2.jpg',
        title: 'Census page 2',
        alt: 'Census page 2',
        caption: '1900 Census page 2',
      },
    ];
    const { host, rerender } = mount(
      <ArchivalLightbox items={items} activeIndex={0} onClose={onClose} onChangeIndex={onChangeIndex} />
    );
    const dialog = host.querySelector('dialog');
    expect(dialog).not.toBeNull();
    // Click toolbar buttons (zoom in, rotate, ruler, filter, next, prev, reset)
    const buttons = Array.from(host.querySelectorAll('button'));
    for (const btn of buttons) {
      const label = `${btn.getAttribute('aria-label') ?? ''} ${btn.textContent ?? ''}`;
      if (/Close/i.test(label)) {
        continue;
      }
      act(() => {
        btn.click();
      });
    }
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '-' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '0' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }));
    });
    await rerender(
      <ArchivalLightbox items={items} activeIndex={1} onClose={onClose} onChangeIndex={onChangeIndex} />
    );
    await rerender(
      <ArchivalLightbox items={items} activeIndex={null} onClose={onClose} onChangeIndex={onChangeIndex} />
    );
    expect(onChangeIndex).toHaveBeenCalled();
  });
});

describe('receiptNotesHelper branch coverage', () => {
  it('covers validateSafeHttpsReceiptUrl, parseCostItemMetadata, composeCostItemNotes, buildCategoryMonthlyBars, and formatTabularUtcDate', () => {
    expect(validateSafeHttpsReceiptUrl('   ').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl(`https://archive.example.com/${'a'.repeat(210)}`).ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://archive.example.com/a b').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('not a url').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('http://archive.example.com/r').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://user:pass@archive.example.com/r').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://archive.example.com:8443/r').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://localhost/r').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://archive.example.com/%2fsecret').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://archive.example.com/a/..').ok).toBe(true); // URL normalizes ..
    expect(validateSafeHttpsReceiptUrl('https://archive.example.com/invoice.pdf').ok).toBe(true);

    expect(
      parseCostItemMetadata({
        notes: '[Date: 2026-05-01] Domain renewal [Receipt](https://archive.example.com/inv.pdf)',
      })
    ).toEqual({
      cleanNotes: 'Domain renewal',
      receiptUrl: 'https://archive.example.com/inv.pdf',
      incurredDate: '2026-05-01',
    });
    expect(
      parseCostItemMetadata({
        notes: 'Plain note',
        receipt_url: 'https://archive.example.com/explicit.pdf',
        incurred_date: '2026-06-15',
      })
    ).toEqual({
      cleanNotes: 'Plain note',
      receiptUrl: 'https://archive.example.com/explicit.pdf',
      incurredDate: '2026-06-15',
    });
    expect(
      parseCostItemMetadata({
        receipt_url: 'http://bad.example.com',
        incurred_date: 'not-a-date',
      })
    ).toEqual({
      cleanNotes: '',
      receiptUrl: null,
      incurredDate: null,
    });

    expect(
      composeCostItemNotes({
        cleanNotes: 'Hosting',
        receiptUrl: 'https://archive.example.com/r',
        incurredDate: '2026-05-01',
      })
    ).toBe('[Date: 2026-05-01] Hosting [Receipt](https://archive.example.com/r)');
    expect(composeCostItemNotes({ cleanNotes: '' })).toBe('');

    expect(buildCategoryMonthlyBars([], 0)).toEqual([]);
    const bars = buildCategoryMonthlyBars(
      [
        {
          id: '1',
          category: 'hosting',
          cadence: 'monthly',
          monthly_equivalent_cents: 500,
          annual_equivalent_cents: 6000,
        },
        {
          id: '2',
          category: 'domain',
          cadence: 'annual',
          monthly_equivalent_cents: 500,
          annual_equivalent_cents: 6000,
        },
        {
          id: '3',
          category: 'storage',
          cadence: 'one_time',
          monthly_equivalent_cents: 100,
          annual_equivalent_cents: 100,
        },
      ] as never,
      1000
    );
    expect(bars.length).toBe(2);

    expect(formatTabularUtcDate(null)).toBe('—');
    expect(formatTabularUtcDate('2026-05-01')).toBe('2026-05-01');
    expect(formatTabularUtcDate('not-a-date')).toBe('not-a-date');
    expect(formatTabularUtcDate('2026-05-01T14:30:00Z')).toBe('2026-05-01');
  });
});

describe('timePageDomHelpers branch coverage', () => {
  it('covers era computation, anchor years, slider pointer, mobile scroll lock, dismiss listeners, and sticky observer', () => {
    expect(computeAvailableErasInYear(null, [], 'all')).toEqual([]);
    expect(
      findAdjacentAnchorYears(
        [{ year: 1850 } as never, { year: 1900 } as never, { year: 1950 } as never],
        1900
      )
    ).toEqual({
      prevAnchorYear: 1850,
      nextAnchorYear: 1950,
    });

    const input = document.createElement('input');
    input.type = 'range';
    input.getBoundingClientRect = () => ({
      left: 0,
      width: 200,
      top: 0,
      bottom: 20,
      right: 200,
      height: 20,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    expect(computeSliderYearFromClientX(input, 100)).not.toBeNull();

    // Mobile scroll lock
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn(() => ({ matches: true }) as unknown as MediaQueryList);
    const unlock = attachMobileYearSheetScrollLock();
    expect(document.body.style.position).toBe('fixed');
    unlock?.();
    expect(document.body.style.position).toBe('');

    window.matchMedia = vi.fn(() => ({ matches: false }) as unknown as MediaQueryList);
    expect(attachMobileYearSheetScrollLock()).toBeUndefined();
    window.matchMedia = origMatchMedia;

    // Dismiss listeners
    const wrap = document.createElement('div');
    const inside = document.createElement('span');
    wrap.appendChild(inside);
    const trigger = document.createElement('button');
    document.body.appendChild(wrap);
    document.body.appendChild(trigger);
    const onClose = vi.fn();
    const detachDismiss = attachMoreYearsDismissListeners({ current: wrap }, { current: trigger }, onClose);
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    inside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    detachDismiss();
    expect(onClose).toHaveBeenCalledTimes(2);
    wrap.remove();
    trigger.remove();

    // Sticky scrubber observer
    const sentinel = document.createElement('div');
    const scrubberWrap = document.createElement('div');
    const onStuck = vi.fn();
    const detachSticky = attachStickyScrubberObserver(
      { current: sentinel },
      { current: scrubberWrap },
      { current: false },
      onStuck
    );
    window.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('scroll')); // pendingFrame guard
    detachSticky?.();
    expect(onStuck).toHaveBeenCalled();
  });
});

describe('pronunciationPlayback branch coverage', () => {
  it('covers same-origin checks, single audio, sequential audio, token audio fallback, and owner stops', () => {
    expect(isSameOriginAudioUrl('/audio/a.mp3')).toBe(true);
    expect(isSameOriginAudioUrl('https://other.example.org/a.mp3')).toBe(false);
    expect(playSequentialAudioUrls([], vi.fn())).toBe(false);
    expect(playTokenAudioUrls([], vi.fn())).toBe(false);

    const origAudio = globalThis.Audio;
    const listeners = new Map<string, () => void>();
    (globalThis as unknown as { Audio: unknown }).Audio = class {
      currentTime = 0;
      pause = vi.fn();
      play = vi.fn(() => Promise.resolve());
      addEventListener = vi.fn((ev: string, cb: () => void) => {
        listeners.set(ev, cb);
      });
    };

    const onStopped1 = vi.fn();
    expect(playSingleAudioUrl('/audio/a.mp3', onStopped1)).toBe(true);
    stopPronunciationIfOwner(vi.fn()); // non-owner ignored
    stopPronunciationIfOwner(onStopped1); // owner stops
    expect(onStopped1).toHaveBeenCalledTimes(1);

    const onStopped2 = vi.fn();
    expect(playTokenAudioUrls(['/audio/a.mp3'], onStopped2)).toBe(true);
    listeners.get('ended')?.();
    expect(onStopped2).toHaveBeenCalledTimes(1);

    const onStopped3 = vi.fn();
    expect(playSequentialAudioUrls(['/audio/1.mp3', '/audio/2.mp3'], onStopped3, { gapMs: 0 })).toBe(true);
    listeners.get('ended')?.();
    listeners.get('ended')?.();
    expect(onStopped3).toHaveBeenCalledTimes(1);

    const onStopped4 = vi.fn();
    expect(playSequentialAudioUrls(['/audio/1.mp3', '/audio/2.mp3'], onStopped4, { gapMs: 50 })).toBe(true);
    listeners.get('ended')?.();
    stopActivePronunciation();
    expect(onStopped4).toHaveBeenCalledTimes(1);

    (globalThis as unknown as { Audio: unknown }).Audio = origAudio;
  });
});
