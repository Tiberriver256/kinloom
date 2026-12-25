import type { SourceInspectorRequest, SourceReaderRequest } from '@kinloom/core';
import type React from 'react';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { areSourceReaderRequestsEqual } from '../lib/sourceReaderUrl.js';
import { useArchiveData } from './ArchiveDataContext.js';

export interface PivotCrumb {
  slug: string;
  name: string;
  year: number | null;
}

export type LooseOptional<T> = {
  [K in keyof T]: undefined extends T[K] ? T[K] | undefined : T[K];
};

export type SourceReaderRequestInput = {
  [K in keyof SourceReaderRequest]: SourceReaderRequest[K] | undefined;
} & Pick<SourceReaderRequest, 'sourceId'>;

export type SourceInspectorRequestInput = {
  [K in keyof SourceInspectorRequest]: SourceInspectorRequest[K] | undefined;
} & Pick<SourceInspectorRequest, 'sourceId'>;

function stripUndefinedProps<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as T;
}

export const SINGLE_KEY_SHORTCUTS_STORAGE_KEY = 'kinloom-single-key-shortcuts';

export function readStoredSingleKeyShortcutsPreference(): boolean {
  if (typeof window === 'undefined') {
    return true;
  }
  try {
    return window.localStorage.getItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

function persistSingleKeyShortcutsPreference(enabled: boolean): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Restricted storage contexts still update in-memory state.
  }
}

export interface ArchiveUiStateValue {
  pivotTrail: PivotCrumb[];
  sourceReader: SourceReaderRequest | null;
  sourceInspector: SourceInspectorRequest | null;
  searchOpen: boolean;
  inviteBannerVisible: boolean;
  singleKeyShortcutsEnabled: boolean;
}

export interface ArchiveUiActionsValue {
  setActiveYear: (y: number | null) => void;
  pushPivot: (crumb: PivotCrumb) => void;
  openSourceReader: (req: SourceReaderRequestInput) => void;
  updateSourceReader: (req: SourceReaderRequestInput) => void;
  closeSourceReader: () => void;
  openSourceInspector: (req: SourceInspectorRequestInput) => void;
  closeSourceInspector: () => void;
  openSearch: () => void;
  closeSearch: () => void;
  setInviteBannerVisible: (visible: boolean) => void;
  setSingleKeyShortcutsEnabled: (enabled: boolean) => void;
}

export interface ArchiveUiContextValue extends ArchiveUiStateValue, ArchiveUiActionsValue {
  activeYear: number | null;
}

const ArchiveUiActionsContext = createContext<ArchiveUiActionsValue | null>(null);
const ArchiveUiStateContext = createContext<ArchiveUiStateValue | null>(null);
const ArchiveActiveYearContext = createContext<number | null>(null);

export const ArchiveUiProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { ensureReadings } = useArchiveData();
  const [activeYear, setActiveYear] = useState<number | null>(null);
  const [pivotTrail, setPivotTrail] = useState<PivotCrumb[]>([]);
  const [sourceReader, setSourceReader] = useState<SourceReaderRequest | null>(null);
  const [sourceInspector, setSourceInspector] = useState<SourceInspectorRequest | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [inviteBannerVisible, setInviteBannerVisible] = useState(false);
  const [singleKeyShortcutsEnabled, setSingleKeyShortcutsEnabledState] = useState<boolean>(() =>
    readStoredSingleKeyShortcutsPreference()
  );

  const setSingleKeyShortcutsEnabled = useCallback((enabled: boolean) => {
    setSingleKeyShortcutsEnabledState(enabled);
    persistSingleKeyShortcutsPreference(enabled);
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== SINGLE_KEY_SHORTCUTS_STORAGE_KEY && event.key !== null) {
        return;
      }
      setSingleKeyShortcutsEnabledState(event.newValue !== 'false');
    };
    window.addEventListener('storage', onStorage);
    return (): void => {
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const openSourceReader = useCallback(
    (req: SourceReaderRequestInput) => {
      ensureReadings();
      setSourceInspector(null);
      const normalized = stripUndefinedProps(req) as SourceReaderRequest;
      setSourceReader((prev) => (areSourceReaderRequestsEqual(prev, normalized) ? prev : normalized));
    },
    [ensureReadings]
  );

  const updateSourceReader = useCallback((req: SourceReaderRequestInput) => {
    const normalized = stripUndefinedProps(req) as SourceReaderRequest;
    setSourceReader((prev) => {
      if (!prev || areSourceReaderRequestsEqual(prev, normalized)) {
        return prev;
      }
      return normalized;
    });
  }, []);

  const closeSourceReader = useCallback(() => {
    setSourceReader(null);
  }, []);

  const openSourceInspector = useCallback((req: SourceInspectorRequestInput) => {
    setSourceInspector(stripUndefinedProps(req) as SourceInspectorRequest);
  }, []);

  const closeSourceInspector = useCallback(() => {
    setSourceInspector(null);
  }, []);

  const openSearch = useCallback(() => {
    ensureReadings();
    setSearchOpen(true);
  }, [ensureReadings]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => {
          if (!prev) {
            ensureReadings();
          }
          return !prev;
        });
      } else if (
        singleKeyShortcutsEnabled &&
        e.key === '/' &&
        !inInput &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        ensureReadings();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return (): void => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [ensureReadings, singleKeyShortcutsEnabled]);

  const pushPivot = useCallback((crumb: PivotCrumb) => {
    setPivotTrail((prev) => {
      const next = prev.filter((c) => c.slug !== crumb.slug);
      return [...next.slice(-3), crumb];
    });
  }, []);

  const actionsValue = useMemo<ArchiveUiActionsValue>(
    () => ({
      setActiveYear,
      pushPivot,
      openSourceReader,
      updateSourceReader,
      closeSourceReader,
      openSourceInspector,
      closeSourceInspector,
      openSearch,
      closeSearch,
      setInviteBannerVisible,
      setSingleKeyShortcutsEnabled,
    }),
    [
      pushPivot,
      openSourceReader,
      updateSourceReader,
      closeSourceReader,
      openSourceInspector,
      closeSourceInspector,
      openSearch,
      closeSearch,
      setSingleKeyShortcutsEnabled,
    ]
  );

  const stateValue = useMemo<ArchiveUiStateValue>(
    () => ({
      pivotTrail,
      sourceReader,
      sourceInspector,
      searchOpen,
      inviteBannerVisible,
      singleKeyShortcutsEnabled,
    }),
    [pivotTrail, sourceReader, sourceInspector, searchOpen, inviteBannerVisible, singleKeyShortcutsEnabled]
  );

  return (
    <ArchiveUiActionsContext.Provider value={actionsValue}>
      <ArchiveUiStateContext.Provider value={stateValue}>
        <ArchiveActiveYearContext.Provider value={activeYear}>{children}</ArchiveActiveYearContext.Provider>
      </ArchiveUiStateContext.Provider>
    </ArchiveUiActionsContext.Provider>
  );
};

export function useArchiveUiActions(): ArchiveUiActionsValue {
  const ctx = useContext(ArchiveUiActionsContext);
  if (!ctx) {
    throw new Error('useArchiveUiActions must be used inside ArchiveUiProvider');
  }
  return ctx;
}

export function useOptionalArchiveUiActions(): ArchiveUiActionsValue | null {
  return useContext(ArchiveUiActionsContext);
}

export function useArchiveUiState(): ArchiveUiStateValue {
  const ctx = useContext(ArchiveUiStateContext);
  if (!ctx) {
    throw new Error('useArchiveUiState must be used inside ArchiveUiProvider');
  }
  return ctx;
}

export function useOptionalArchiveUiState(): ArchiveUiStateValue | null {
  return useContext(ArchiveUiStateContext);
}

export function useArchiveActiveYear(): number | null {
  return useContext(ArchiveActiveYearContext);
}

export function useOptionalArchiveUi(): ArchiveUiContextValue | null {
  const state = useContext(ArchiveUiStateContext);
  const actions = useContext(ArchiveUiActionsContext);
  const activeYear = useContext(ArchiveActiveYearContext);
  return useMemo(() => {
    if (!state || !actions) {
      return null;
    }
    return {
      activeYear,
      ...state,
      ...actions,
    };
  }, [activeYear, state, actions]);
}

export function useArchiveUi(): ArchiveUiContextValue {
  const ctx = useOptionalArchiveUi();
  if (!ctx) {
    throw new Error('useArchiveUi must be used inside ArchiveUiProvider');
  }
  return ctx;
}
