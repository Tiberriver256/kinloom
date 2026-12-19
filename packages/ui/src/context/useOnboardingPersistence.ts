import {
  type ArchiveDataSource,
  applyOnboardingPatch,
  type ChecklistVisibility,
  createDefaultUserOnboardingState,
  type OnboardingRole,
  type OnboardingSessionResponse,
  type UpdateOnboardingStateRequest,
  type UserOnboardingState,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildOnboardingStorageKey,
  type OnboardingClientSignal,
  parseStoredOnboardingState,
  resolveOnboardingSignalStepId,
} from '../lib/onboardingStorage.js';
import { KINLOOM_UI_VERSION } from '../version.js';

function readBrowserStorageOrigin(): string {
  if (typeof window === 'undefined') {
    return 'ssr';
  }
  return window.location?.origin || 'default';
}

function readLocalOnboardingState(storageKey: string): UserOnboardingState | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return parseStoredOnboardingState(window.localStorage.getItem(storageKey));
  } catch {
    return null;
  }
}

function writeLocalOnboardingState(storageKey: string, state: UserOnboardingState): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private browsing errors so onboarding never crashes the UI.
  }
}

export interface UseOnboardingPersistenceParams {
  readonly isAuthenticatedUser: boolean;
  readonly sessionEmail: string | null | undefined;
  readonly dataSource: ArchiveDataSource;
  readonly role: OnboardingRole;
  readonly initialOnboarding?: OnboardingSessionResponse | undefined;
}

export interface UseOnboardingPersistenceResult {
  readonly state: UserOnboardingState;
  readonly firstLoginPending: boolean;
  readonly hydrated: boolean;
  readonly lastAnnouncement: string;
  readonly announcementSeq: number;
  readonly stateRef: React.RefObject<UserOnboardingState>;
  readonly firstLoginPendingRef: React.RefObject<boolean>;
  readonly completeStep: (stepId: string) => void;
  readonly skipStep: (stepId: string) => void;
  readonly completeChapter: (chapterId: string) => void;
  readonly recordSignal: (signal: OnboardingClientSignal) => void;
  readonly setChecklistVisibility: (visibility: ChecklistVisibility) => void;
  readonly dismissChecklist: () => void;
  readonly reopenChecklist: () => void;
  readonly dismissTutorialModal: () => void;
  readonly resetProgress: () => void;
}

export function useOnboardingPersistence({
  isAuthenticatedUser,
  sessionEmail,
  dataSource,
  role,
  initialOnboarding,
}: UseOnboardingPersistenceParams): UseOnboardingPersistenceResult {
  const storageKey = useMemo(() => buildOnboardingStorageKey(readBrowserStorageOrigin()), []);

  const [state, setState] = useState<UserOnboardingState>(() => {
    if (isAuthenticatedUser && initialOnboarding) {
      return initialOnboarding.state;
    }
    const local = readLocalOnboardingState(storageKey);
    return local ?? createDefaultUserOnboardingState(null);
  });
  const [firstLoginPending, setFirstLoginPending] = useState<boolean>(
    isAuthenticatedUser && initialOnboarding ? initialOnboarding.is_first_login : false
  );
  const [hydrated, setHydrated] = useState<boolean>(!isAuthenticatedUser || initialOnboarding !== undefined);
  const [announcementState, setAnnouncementState] = useState<{
    readonly text: string;
    readonly seq: number;
  }>({ text: '', seq: 0 });

  const stateRef = useRef<UserOnboardingState>(state);
  const firstLoginPendingRef = useRef<boolean>(firstLoginPending);
  const staleOnboardingRef = useRef<OnboardingSessionResponse | null>(null);
  const ownerEmailByOnboardingRef = useRef<WeakMap<OnboardingSessionResponse, string | null>>(new WeakMap());

  useEffect(() => {
    stateRef.current = state;
    firstLoginPendingRef.current = firstLoginPending;
  }, [state, firstLoginPending]);

  // Sync persisted onboarding state when session principal or account email changes.
  useEffect(() => {
    if (isAuthenticatedUser) {
      if (initialOnboarding !== undefined && staleOnboardingRef.current !== initialOnboarding) {
        const currentEmail = sessionEmail ?? null;
        const ownerEmail = ownerEmailByOnboardingRef.current.get(initialOnboarding);
        if (ownerEmail === undefined || ownerEmail === currentEmail) {
          ownerEmailByOnboardingRef.current.set(initialOnboarding, currentEmail);
          setState(initialOnboarding.state);
          setFirstLoginPending(initialOnboarding.is_first_login);
          setHydrated(true);
          return undefined;
        }
      }

      if (dataSource.getOnboardingState) {
        const controller = new AbortController();
        let cancelled = false;
        setHydrated(false);
        void dataSource
          .getOnboardingState({ signal: controller.signal })
          .then((response) => {
            if (cancelled) {
              return;
            }
            setState(response.state);
            setFirstLoginPending(response.is_first_login);
            setHydrated(true);
          })
          .catch(() => {
            if (cancelled) {
              return;
            }
            const fallback = readLocalOnboardingState(storageKey) ?? createDefaultUserOnboardingState(null);
            setState(fallback);
            setFirstLoginPending(false);
            setHydrated(true);
          });
        return (): void => {
          cancelled = true;
          controller.abort();
        };
      }
    } else if (initialOnboarding !== undefined) {
      staleOnboardingRef.current = initialOnboarding;
    }

    const local = readLocalOnboardingState(storageKey) ?? createDefaultUserOnboardingState(null);
    setState(local);
    setFirstLoginPending(false);
    setHydrated(true);
    return undefined;
  }, [isAuthenticatedUser, sessionEmail, dataSource, storageKey, initialOnboarding]);

  const applyPatch = useCallback(
    (patch: UpdateOnboardingStateRequest, announcement?: string): void => {
      const nowIso = new Date().toISOString();
      const next = applyOnboardingPatch(
        {
          state: stateRef.current,
          first_login_pending: firstLoginPendingRef.current,
        },
        patch,
        nowIso
      );
      stateRef.current = next.state;
      firstLoginPendingRef.current = next.first_login_pending;
      setState(next.state);
      setFirstLoginPending(next.first_login_pending);
      if (announcement) {
        setAnnouncementState((prev) => ({ text: announcement, seq: prev.seq + 1 }));
      }

      if (isAuthenticatedUser && dataSource.updateOnboardingState) {
        void dataSource
          .updateOnboardingState(patch)
          .then((serverResponse) => {
            stateRef.current = serverResponse.state;
            firstLoginPendingRef.current = serverResponse.is_first_login;
            setState(serverResponse.state);
            setFirstLoginPending(serverResponse.is_first_login);
          })
          .catch(() => {
            // Keep optimistic local state if the network request fails.
          });
      } else {
        writeLocalOnboardingState(storageKey, next.state);
      }
    },
    [isAuthenticatedUser, dataSource, storageKey]
  );

  const completeStep = useCallback(
    (stepId: string): void => {
      const trimmed = stepId.trim();
      if (!trimmed || stateRef.current.completed_step_ids.includes(trimmed)) {
        return;
      }
      applyPatch({ complete_step_ids: [trimmed] }, 'Onboarding step marked complete.');
    },
    [applyPatch]
  );

  const skipStep = useCallback(
    (stepId: string): void => {
      const trimmed = stepId.trim();
      if (
        !trimmed ||
        stateRef.current.completed_step_ids.includes(trimmed) ||
        stateRef.current.skipped_step_ids.includes(trimmed)
      ) {
        return;
      }
      applyPatch({ skip_step_ids: [trimmed] }, 'Onboarding step skipped.');
    },
    [applyPatch]
  );

  const completeChapter = useCallback(
    (chapterId: string): void => {
      const trimmed = chapterId.trim();
      if (!trimmed || stateRef.current.completed_chapter_ids.includes(trimmed)) {
        return;
      }
      applyPatch(
        { complete_chapter_ids: [trimmed], last_seen_version: KINLOOM_UI_VERSION },
        'Tutorial chapter marked complete.'
      );
    },
    [applyPatch]
  );

  const recordSignal = useCallback(
    (signal: OnboardingClientSignal): void => {
      const stepId = resolveOnboardingSignalStepId(signal, role);
      if (stepId) {
        completeStep(stepId);
      }
    },
    [role, completeStep]
  );

  const setChecklistVisibility = useCallback(
    (visibility: ChecklistVisibility): void => {
      if (stateRef.current.checklist_visibility === visibility) {
        return;
      }
      const label =
        visibility === 'open'
          ? 'Getting Started checklist expanded.'
          : visibility === 'collapsed'
            ? 'Getting Started checklist collapsed.'
            : 'Getting Started checklist dismissed.';
      applyPatch({ checklist_visibility: visibility }, label);
    },
    [applyPatch]
  );

  const dismissChecklist = useCallback((): void => {
    applyPatch({ dismiss_checklist: true }, 'Getting Started checklist dismissed.');
  }, [applyPatch]);

  const reopenChecklist = useCallback((): void => {
    applyPatch({ checklist_visibility: 'open' }, 'Getting Started checklist opened.');
  }, [applyPatch]);

  const dismissTutorialModal = useCallback((): void => {
    applyPatch({ dismiss_tutorial_modal: true, last_seen_version: KINLOOM_UI_VERSION });
  }, [applyPatch]);

  const resetProgress = useCallback((): void => {
    applyPatch({ reset_progress: true }, 'Onboarding progress reset.');
  }, [applyPatch]);

  return {
    state,
    firstLoginPending,
    hydrated,
    lastAnnouncement: announcementState.text,
    announcementSeq: announcementState.seq,
    stateRef,
    firstLoginPendingRef,
    completeStep,
    skipStep,
    completeChapter,
    recordSignal,
    setChecklistVisibility,
    dismissChecklist,
    reopenChecklist,
    dismissTutorialModal,
    resetProgress,
  };
}
