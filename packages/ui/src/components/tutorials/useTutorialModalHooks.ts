import type React from 'react';
import { useEffect, useState } from 'react';
import { createManagedTimeout } from '../../hooks/useTransientFlag.js';
import {
  DEFAULT_TUTORIAL_VIEWPORT_CONTEXT,
  type TutorialViewportContext,
} from '../../lib/coreTutorialChapters.js';
import { type ResolvedTutorialCatalog, resolveInitialTutorialChapterId } from '../../lib/tutorialModel.js';
import {
  COMPACT_DESKTOP_TOPBAR_MEDIA_QUERY,
  MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH,
} from '../topBar/useTopBarBehavior.js';
import { handleTutorialDialogKeyDown } from './tutorialModalState.js';

const MOBILE_TOPBAR_MEDIA_QUERY = `(max-width: ${MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH}px)`;
const MOBILE_TREE_TOOLBAR_MAX_WIDTH = 639;
const MOBILE_TREE_TOOLBAR_MEDIA_QUERY = `(max-width: ${MOBILE_TREE_TOOLBAR_MAX_WIDTH}px)`;
const COARSE_POINTER_MEDIA_QUERY = '(pointer: coarse)';

export function readTutorialViewportContext(): TutorialViewportContext {
  if (typeof window === 'undefined') {
    return DEFAULT_TUTORIAL_VIEWPORT_CONTEXT;
  }
  const matchMediaFn = typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null;
  const isMobile =
    window.innerWidth <= MOBILE_TOPBAR_AUTOHIDE_MAX_WIDTH ||
    Boolean(matchMediaFn?.(MOBILE_TOPBAR_MEDIA_QUERY)?.matches);
  const isCompactDesktop = !isMobile && Boolean(matchMediaFn?.(COMPACT_DESKTOP_TOPBAR_MEDIA_QUERY)?.matches);
  const isCompactTreeToolbar =
    window.innerWidth <= MOBILE_TREE_TOOLBAR_MAX_WIDTH ||
    Boolean(matchMediaFn?.(MOBILE_TREE_TOOLBAR_MEDIA_QUERY)?.matches);
  const isCoarsePointer = Boolean(matchMediaFn?.(COARSE_POINTER_MEDIA_QUERY)?.matches);
  return {
    viewport: isMobile ? 'mobile' : isCompactDesktop ? 'compact-desktop' : 'desktop',
    isCoarsePointer,
    isCompactTreeToolbar,
  };
}

export function useTutorialViewportContext(): TutorialViewportContext {
  const [context, setContext] = useState<TutorialViewportContext>(readTutorialViewportContext);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const sync = (): void => {
      const next = readTutorialViewportContext();
      setContext((prev) =>
        prev.viewport === next.viewport &&
        prev.isCoarsePointer === next.isCoarsePointer &&
        prev.isCompactTreeToolbar === next.isCompactTreeToolbar
          ? prev
          : next
      );
    };
    sync();
    window.addEventListener('resize', sync, { passive: true });
    const matchMediaFn = typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null;
    const queries = matchMediaFn
      ? [
          matchMediaFn(MOBILE_TOPBAR_MEDIA_QUERY),
          matchMediaFn(COMPACT_DESKTOP_TOPBAR_MEDIA_QUERY),
          matchMediaFn(MOBILE_TREE_TOOLBAR_MEDIA_QUERY),
          matchMediaFn(COARSE_POINTER_MEDIA_QUERY),
        ].filter((mql): mql is MediaQueryList => Boolean(mql && typeof mql.addEventListener === 'function'))
      : [];
    for (const mql of queries) {
      mql.addEventListener('change', sync);
    }
    return (): void => {
      window.removeEventListener('resize', sync);
      for (const mql of queries) {
        mql.removeEventListener('change', sync);
      }
    };
  }, []);

  return context;
}

export function useTutorialModalSessionState(params: {
  readonly open: boolean;
  readonly activeTutorialChapterId: string | null | undefined;
  readonly catalog: ResolvedTutorialCatalog | undefined;
  readonly ensureTutorialCatalogLoaded: (() => void) | undefined;
}) {
  const { open, activeTutorialChapterId, catalog, ensureTutorialCatalogLoaded } = params;
  const openSessionKey = open ? (activeTutorialChapterId ?? '__open__') : null;
  const [prevOpenSessionKey, setPrevOpenSessionKey] = useState<string | null>(null);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [suppressAutoOpenChecked, setSuppressAutoOpenChecked] = useState(true);

  useEffect(() => {
    if (open) {
      ensureTutorialCatalogLoaded?.();
    }
  }, [open, ensureTutorialCatalogLoaded]);

  if (openSessionKey !== prevOpenSessionKey) {
    setPrevOpenSessionKey(openSessionKey);
    if (open && catalog) {
      setSelectedChapterId(resolveInitialTutorialChapterId(catalog, activeTutorialChapterId));
      setStepIndex(0);
      setMobileRailOpen(false);
      setSuppressAutoOpenChecked(true);
    }
  } else if (open && catalog && catalog.chapters.length > 0 && selectedChapterId === null) {
    setSelectedChapterId(resolveInitialTutorialChapterId(catalog, activeTutorialChapterId));
  }

  return {
    selectedChapterId,
    setSelectedChapterId,
    stepIndex,
    setStepIndex,
    mobileRailOpen,
    setMobileRailOpen,
    suppressAutoOpenChecked,
    setSuppressAutoOpenChecked,
  };
}

export function useTutorialDialogListeners(params: {
  readonly open: boolean;
  readonly dialogRef: React.RefObject<HTMLDialogElement | null>;
  readonly shellRef: React.RefObject<HTMLDivElement | null>;
  readonly clampedStepIndex: number;
  readonly activeChapterStepsLength: number;
  readonly setStepIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly handleCloseRef: React.RefObject<() => void>;
}): void {
  const {
    open,
    dialogRef,
    shellRef,
    clampedStepIndex,
    activeChapterStepsLength,
    setStepIndex,
    handleCloseRef,
  } = params;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) {
      return undefined;
    }
    const onDialogKeyDown = (event: KeyboardEvent): void => {
      handleTutorialDialogKeyDown({
        event,
        dialog,
        shellEl: shellRef.current,
        clampedStepIndex,
        activeChapterStepsLength,
        setStepIndex,
      });
    };
    const onDialogClick = (event: MouseEvent): void => {
      if (event.target === dialog) {
        handleCloseRef.current();
      }
    };
    dialog.addEventListener('keydown', onDialogKeyDown);
    dialog.addEventListener('click', onDialogClick);
    return (): void => {
      dialog.removeEventListener('keydown', onDialogKeyDown);
      dialog.removeEventListener('click', onDialogClick);
    };
  }, [open, dialogRef, shellRef, clampedStepIndex, activeChapterStepsLength, setStepIndex, handleCloseRef]);
}

const onboardingChecklistFocusTimer = createManagedTimeout();

export function focusOnboardingChecklistLater(): void {
  onboardingChecklistFocusTimer.schedule(() => {
    document.getElementById('onboarding-checklist')?.focus({ preventScroll: false });
  }, 0);
}
