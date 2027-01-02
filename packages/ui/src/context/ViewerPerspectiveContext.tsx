import type { ArchiveBundle, Person } from '@kinloom/core';
import type React from 'react';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useArchiveData } from './ArchiveDataContext.js';

export const VIEWER_PERSPECTIVE_STORAGE_KEY = 'kinloom:viewer-perspective-person-id';

/**
 * Privacy boundary: excludes living people in `'public'` builds and redacted `'Living'`
 * placeholders in all builds from the viewer-perspective picker and relationship chips.
 */
export function isEligibleViewerPerspectivePerson(
  person: Person,
  buildMode: ArchiveBundle['meta']['build_mode']
): boolean {
  if (person.is_living && (buildMode === 'public' || person.full_name.trim() === 'Living')) {
    return false;
  }
  return true;
}

function resolveDefaultSessionStorage(): Storage | null {
  return typeof window === 'undefined' ? null : window.sessionStorage;
}

export function readStoredViewerPersonId(
  storage: Storage | null = resolveDefaultSessionStorage()
): string | null {
  if (!storage) {
    return null;
  }
  try {
    const stored = storage.getItem(VIEWER_PERSPECTIVE_STORAGE_KEY);
    const trimmed = stored?.trim() ?? '';
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function writeStoredViewerPersonId(
  personId: string | null,
  storage: Storage | null = resolveDefaultSessionStorage()
): void {
  if (!storage) {
    return;
  }
  try {
    if (personId && personId.trim().length > 0) {
      storage.setItem(VIEWER_PERSPECTIVE_STORAGE_KEY, personId.trim());
    } else {
      storage.removeItem(VIEWER_PERSPECTIVE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode security errors.
  }
}

export interface ViewerPerspectiveContextValue {
  readonly viewerPersonId: string | null;
  readonly viewerPerson: Person | null;
  readonly selectablePeople: readonly Person[];
  readonly setViewerPersonId: (personId: string | null) => void;
  readonly clearViewerPerson: () => void;
}

const DEFAULT_VIEWER_PERSPECTIVE_VALUE: ViewerPerspectiveContextValue = {
  viewerPersonId: null,
  viewerPerson: null,
  selectablePeople: [],
  setViewerPersonId: () => {},
  clearViewerPerson: () => {},
};

const ViewerPerspectiveContext = createContext<ViewerPerspectiveContextValue | null>(null);

export interface ViewerPerspectiveProviderProps {
  readonly children: React.ReactNode;
  readonly initialViewerPersonId?: string | null | undefined;
}

export const ViewerPerspectiveProvider: React.FC<ViewerPerspectiveProviderProps> = ({
  children,
  initialViewerPersonId,
}) => {
  const { bundle, peopleById } = useArchiveData();
  const [rawViewerPersonId, setRawViewerPersonId] = useState<string | null>(() => {
    if (initialViewerPersonId !== undefined) {
      return initialViewerPersonId;
    }
    return readStoredViewerPersonId();
  });

  const getSelectablePeople = useMemo<() => readonly Person[]>(() => {
    let cached: readonly Person[] | null = null;
    return () => {
      if (cached !== null) {
        return cached;
      }
      if (!bundle) {
        cached = [];
        return cached;
      }
      const buildMode = bundle.meta.build_mode;
      const eligible: Person[] = [];
      for (let i = 0; i < bundle.people.length; i += 1) {
        const person = bundle.people[i];
        if (person && isEligibleViewerPerspectivePerson(person, buildMode)) {
          eligible.push(person);
        }
      }
      eligible.sort(
        (a, b) => a.full_name.localeCompare(b.full_name) || (a.birth_year ?? 9999) - (b.birth_year ?? 9999)
      );
      cached = eligible;
      return cached;
    };
  }, [bundle]);

  const viewerPerson = useMemo<Person | null>(() => {
    if (!bundle || !rawViewerPersonId) {
      return null;
    }
    const matched = peopleById.get(rawViewerPersonId);
    if (!matched || !isEligibleViewerPerspectivePerson(matched, bundle.meta.build_mode)) {
      return null;
    }
    return matched;
  }, [bundle, peopleById, rawViewerPersonId]);

  const setViewerPersonId = useCallback((personId: string | null) => {
    const normalized = personId && personId.trim().length > 0 ? personId.trim() : null;
    setRawViewerPersonId(normalized);
    writeStoredViewerPersonId(normalized);
  }, []);

  const clearViewerPerson = useCallback(() => {
    setViewerPersonId(null);
  }, [setViewerPersonId]);

  const value = useMemo<ViewerPerspectiveContextValue>(() => {
    const ctx = {
      viewerPersonId: viewerPerson ? viewerPerson.id : null,
      viewerPerson,
      get selectablePeople(): readonly Person[] {
        return getSelectablePeople();
      },
      setViewerPersonId,
      clearViewerPerson,
    };
    return ctx;
  }, [viewerPerson, getSelectablePeople, setViewerPersonId, clearViewerPerson]);

  return <ViewerPerspectiveContext.Provider value={value}>{children}</ViewerPerspectiveContext.Provider>;
};

export function useOptionalViewerPerspective(): ViewerPerspectiveContextValue | null {
  return useContext(ViewerPerspectiveContext);
}

export function useViewerPerspective(): ViewerPerspectiveContextValue {
  return useContext(ViewerPerspectiveContext) ?? DEFAULT_VIEWER_PERSPECTIVE_VALUE;
}
