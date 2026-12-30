import type { ArchiveBundle, CompiledKinshipEdgeGraph, Person } from '@kinloom/core';
import { compileKinshipEdgeGraph, findKinshipPathInEdgeGraph } from '@kinloom/core';
import { useMemo } from 'react';
import { useArchiveData } from './ArchiveDataContext.js';
import {
  isEligibleViewerPerspectivePerson,
  useOptionalViewerPerspective,
} from './ViewerPerspectiveContext.js';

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
