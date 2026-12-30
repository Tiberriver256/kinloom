import type { ArchiveBundle, CompiledKinshipEdgeGraph, Person } from '@kinloom/core';
import { compileKinshipEdgeGraph, findKinshipPathInEdgeGraph } from '@kinloom/core';
import type React from 'react';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useArchiveData } from './ArchiveDataContext.js';

export const VIEWER_PERSPECTIVE_STORAGE_KEY = 'kinloom:viewer-perspective-person-id';

interface CachedKinshipEdgeGraphEntry {
  readonly kinshipRef: ArchiveBundle['kinship'];
  readonly graph: CompiledKinshipEdgeGraph;
}

const viewerKinshipGraphCache = new WeakMap<ArchiveBundle, CachedKinshipEdgeGraphEntry>();

function getOrCompileViewerKinshipGraph(bundle: ArchiveBundle): CompiledKinshipEdgeGraph {
  const cached = viewerKinshipGraphCache.get(bundle);
  if (cached && cached.kinshipRef === bundle.kinship) {
    return cached.graph;
  }
  const graph = compileKinshipEdgeGraph(bundle.kinship);
  viewerKinshipGraphCache.set(bundle, { kinshipRef: bundle.kinship, graph });
  return graph;
}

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

export function formatViewerRelationshipChipText(relationshipLabel: string, viewerName: string): string {
  const trimmedLabel = relationshipLabel.trim();
  const trimmedViewer = viewerName.trim();
  if (!trimmedLabel || !trimmedViewer) {
    return trimmedLabel;
  }
  if (/\bof$/i.test(trimmedLabel)) {
    return `${trimmedLabel} ${trimmedViewer}`;
  }
  return `${trimmedLabel} to ${trimmedViewer}`;
}

export interface ViewerKinshipBadge {
  readonly viewerPerson: Person;
  readonly targetPerson: Person;
  readonly relationshipLabel: string;
  readonly chipText: string;
  readonly kinshipHref: string;
  readonly stepCount: number;
}

export function resolveViewerKinshipBadge(params: {
  readonly bundle: ArchiveBundle;
  readonly viewerPerson: Person;
  readonly targetPerson: Person;
}): ViewerKinshipBadge | null {
  const { bundle, viewerPerson, targetPerson } = params;
  const buildMode = bundle.meta.build_mode;
  if (
    viewerPerson.id === targetPerson.id ||
    !isEligibleViewerPerspectivePerson(viewerPerson, buildMode) ||
    !isEligibleViewerPerspectivePerson(targetPerson, buildMode)
  ) {
    return null;
  }

  const graph = getOrCompileViewerKinshipGraph(bundle);
  const path = findKinshipPathInEdgeGraph({
    fromId: targetPerson.id,
    toId: viewerPerson.id,
    graph,
    fromPerson: targetPerson,
    toPerson: viewerPerson,
  });

  if (!path.connected || path.steps.length === 0) {
    return null;
  }

  return {
    viewerPerson,
    targetPerson,
    relationshipLabel: path.relationshipLabel,
    chipText: formatViewerRelationshipChipText(path.relationshipLabel, viewerPerson.full_name),
    kinshipHref: `/kinship?from=${encodeURIComponent(targetPerson.slug)}&to=${encodeURIComponent(viewerPerson.slug)}`,
    stepCount: path.steps.length,
  };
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

  const selectablePeople = useMemo<readonly Person[]>(() => {
    if (!bundle) {
      return [];
    }
    const buildMode = bundle.meta.build_mode;
    return bundle.people
      .filter((person) => isEligibleViewerPerspectivePerson(person, buildMode))
      .toSorted(
        (a, b) => a.full_name.localeCompare(b.full_name) || (a.birth_year ?? 9999) - (b.birth_year ?? 9999)
      );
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

  const value = useMemo<ViewerPerspectiveContextValue>(
    () => ({
      viewerPersonId: viewerPerson ? viewerPerson.id : null,
      viewerPerson,
      selectablePeople,
      setViewerPersonId,
      clearViewerPerson,
    }),
    [viewerPerson, selectablePeople, setViewerPersonId, clearViewerPerson]
  );

  return <ViewerPerspectiveContext.Provider value={value}>{children}</ViewerPerspectiveContext.Provider>;
};

export function useOptionalViewerPerspective(): ViewerPerspectiveContextValue | null {
  return useContext(ViewerPerspectiveContext);
}

export function useViewerPerspective(): ViewerPerspectiveContextValue {
  return useContext(ViewerPerspectiveContext) ?? DEFAULT_VIEWER_PERSPECTIVE_VALUE;
}

export function useViewerKinshipLabel(targetPersonId: string | null | undefined): ViewerKinshipBadge | null {
  const perspective = useOptionalViewerPerspective();
  const { bundle, peopleById } = useArchiveData();
  const viewerPerson = perspective?.viewerPerson ?? null;

  return useMemo(() => {
    if (!bundle || !viewerPerson || !targetPersonId) {
      return null;
    }
    const targetPerson = peopleById.get(targetPersonId);
    if (!targetPerson) {
      return null;
    }
    return resolveViewerKinshipBadge({ bundle, viewerPerson, targetPerson });
  }, [bundle, peopleById, targetPersonId, viewerPerson]);
}
