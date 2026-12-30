import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ArchivalDiagramLayout, DiagramBounds } from '../../lib/archivalTreeModel.js';
import { formatCardLifespan } from '../../lib/archivalTreeModel.js';
import { resolvePersonPortraitUrl } from '../../lib/personPortrait.js';
import { fitTreeCardNameToWidth } from '../../lib/treeNodeDisplay.js';
import { initialsOf, resolveAssetUrl } from '../Atoms.js';
import {
  buildLayoutSpatialIndex,
  computeQuantizedCullRect,
  rectsIntersect,
  shouldUpdateCullRect,
  type TreeViewportSnapshot,
} from './treeViewportCulling.js';

export type { TreeViewportSnapshot } from './treeViewportCulling.js';

export function getSharedCardClipId(width: number, height: number): string {
  return `tree-card-clip-${width}x${height}`;
}

export type FocusedCanvasTarget =
  | { readonly kind: 'person'; readonly id: string }
  | { readonly kind: 'early-strip'; readonly unionId: string }
  | { readonly kind: 'sibling-toggle'; readonly unionId: string };

export function resolveFocusedCanvasTarget(target: EventTarget | null): FocusedCanvasTarget | null {
  if (!(target instanceof Element)) {
    return null;
  }
  const earlyStripEl = target.closest('.tree-diagram-early-strip[data-union-id]');
  const earlyStripUnionId = earlyStripEl?.getAttribute('data-union-id');
  if (earlyStripUnionId) {
    return { kind: 'early-strip', unionId: earlyStripUnionId };
  }
  const personEl = target.closest('[data-person-id]');
  const personId = personEl?.getAttribute('data-person-id');
  if (personId) {
    return { kind: 'person', id: personId };
  }
  const siblingToggleEl = target.closest('[data-sibling-toggle-union-id]');
  const toggleUnionId = siblingToggleEl?.getAttribute('data-sibling-toggle-union-id');
  if (toggleUnionId) {
    return { kind: 'sibling-toggle', unionId: toggleUnionId };
  }
  return null;
}

export function areFocusedTargetsEqual(
  a: FocusedCanvasTarget | null,
  b: FocusedCanvasTarget | null
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.kind !== b.kind) {
    return false;
  }
  if (a.kind === 'person' && b.kind === 'person') {
    return a.id === b.id;
  }
  if (a.kind !== 'person' && b.kind !== 'person') {
    return a.unionId === b.unionId;
  }
  return false;
}

export function useQuantizedCullRect(
  getViewportSnapshot?: () => TreeViewportSnapshot,
  subscribeTransform?: (listener: (snapshot: TreeViewportSnapshot) => void) => () => void
): DiagramBounds | null {
  const isCullingEnabled = Boolean(getViewportSnapshot && subscribeTransform);
  const [cullRect, setCullRect] = useState<DiagramBounds | null>(() =>
    getViewportSnapshot && subscribeTransform ? computeQuantizedCullRect(getViewportSnapshot()) : null
  );

  useEffect(() => {
    if (!getViewportSnapshot || !subscribeTransform) {
      return undefined;
    }
    const syncSnapshot = (snapshot: TreeViewportSnapshot): void => {
      setCullRect((prev) =>
        shouldUpdateCullRect(prev, snapshot) ? computeQuantizedCullRect(snapshot) : prev
      );
    };
    syncSnapshot(getViewportSnapshot());
    return subscribeTransform(syncSnapshot);
  }, [getViewportSnapshot, subscribeTransform]);

  return isCullingEnabled ? cullRect : null;
}

export function useFocusedCanvasTarget(isCullingEnabled: boolean) {
  const [focusedTarget, setFocusedTarget] = useState<FocusedCanvasTarget | null>(null);

  const handleSvgFocusCapture = useCallback(
    (event: React.FocusEvent<SVGSVGElement>): void => {
      if (!isCullingEnabled) {
        return;
      }
      const next = resolveFocusedCanvasTarget(event.target);
      setFocusedTarget((prev) => (areFocusedTargetsEqual(prev, next) ? prev : next));
    },
    [isCullingEnabled]
  );

  const handleSvgBlurCapture = useCallback(
    (event: React.FocusEvent<SVGSVGElement>): void => {
      if (!isCullingEnabled) {
        return;
      }
      const related = event.relatedTarget;
      if (related instanceof Node && event.currentTarget.contains(related)) {
        return;
      }
      setFocusedTarget((prev) => (prev === null ? prev : null));
    },
    [isCullingEnabled]
  );

  return {
    focusedTarget: isCullingEnabled ? focusedTarget : null,
    handleSvgFocusCapture,
    handleSvgBlurCapture,
  };
}

export interface PreparedDiagramNode {
  readonly node: ArchivalDiagramLayout['nodes'][number];
  readonly cardClipId: string;
  readonly displayName: string;
  readonly compactName: string;
  readonly surnameOrGiven: string;
  readonly lifespan: string;
  readonly thumbUrl: string | null;
  readonly initials: string;
}

export function prepareDiagramNodes(
  nodes: ArchivalDiagramLayout['nodes'],
  personThumbMap: ReadonlyMap<string, string>,
  baseUrl: string
): PreparedDiagramNode[] {
  return nodes.map((node) => {
    const p = node.person;
    const rawThumb = resolvePersonPortraitUrl(p, personThumbMap);
    const detailMaxWidthPx = Math.max(80, node.width - 44 - 10);
    const compactMaxWidthPx = Math.max(96, node.width - 24);
    const overviewMaxWidthPx = Math.max(96, node.width - 20);
    return {
      node,
      cardClipId: getSharedCardClipId(node.width, node.height),
      displayName: fitTreeCardNameToWidth(p.full_name, detailMaxWidthPx, 11.5),
      compactName: fitTreeCardNameToWidth(p.full_name, compactMaxWidthPx, 11.5),
      surnameOrGiven: fitTreeCardNameToWidth(p.full_name, overviewMaxWidthPx, 12),
      lifespan: formatCardLifespan(p),
      thumbUrl: rawThumb ? resolveAssetUrl(rawThumb, baseUrl) : null,
      initials: initialsOf(p.full_name),
    };
  });
}

export function useCulledDiagramLayers(params: {
  readonly layout: ArchivalDiagramLayout;
  readonly preparedNodes: readonly PreparedDiagramNode[];
  readonly cullRect: DiagramBounds | null;
  readonly selectedPersonId: string | null;
  readonly anchorPersonId: string | null;
  readonly kinshipPathPersonIds: ReadonlySet<string> | null;
  readonly focusedTarget: FocusedCanvasTarget | null;
}) {
  const {
    layout,
    preparedNodes,
    cullRect,
    selectedPersonId,
    anchorPersonId,
    kinshipPathPersonIds,
    focusedTarget,
  } = params;
  const spatialIndex = useMemo(() => buildLayoutSpatialIndex(layout), [layout]);

  const visibleBuses = useMemo(
    () =>
      cullRect
        ? layout.buses.filter((_, idx) => {
            const bounds = spatialIndex.busBounds[idx];
            return bounds ? rectsIntersect(bounds, cullRect) : true;
          })
        : layout.buses,
    [layout.buses, spatialIndex.busBounds, cullRect]
  );

  const visibleHangingRails = useMemo(
    () =>
      cullRect
        ? layout.hangingRails.filter((_, idx) => {
            const bounds = spatialIndex.hangingRailBounds[idx];
            return bounds ? rectsIntersect(bounds, cullRect) : true;
          })
        : layout.hangingRails,
    [layout.hangingRails, spatialIndex.hangingRailBounds, cullRect]
  );

  const focusedEarlyStripUnionId = focusedTarget?.kind === 'early-strip' ? focusedTarget.unionId : null;
  const visibleEarlyLossStrips = useMemo(
    () =>
      cullRect
        ? layout.earlyLossStrips.filter((strip, idx) => {
            if (focusedEarlyStripUnionId === strip.unionId) {
              return true;
            }
            const chipIds = spatialIndex.earlyLossStripPersonIds[idx];
            if (selectedPersonId && chipIds?.has(selectedPersonId)) {
              return true;
            }
            const bounds = spatialIndex.earlyLossStripBounds[idx];
            return bounds ? rectsIntersect(bounds, cullRect) : true;
          })
        : layout.earlyLossStrips,
    [
      layout.earlyLossStrips,
      spatialIndex.earlyLossStripBounds,
      spatialIndex.earlyLossStripPersonIds,
      cullRect,
      selectedPersonId,
      focusedEarlyStripUnionId,
    ]
  );

  const focusedSiblingToggleUnionId = focusedTarget?.kind === 'sibling-toggle' ? focusedTarget.unionId : null;
  const visibleSiblingToggles = useMemo(
    () =>
      cullRect
        ? layout.siblingToggles.filter((toggle, idx) => {
            if (focusedSiblingToggleUnionId === toggle.unionId) {
              return true;
            }
            const bounds = spatialIndex.siblingToggleBounds[idx];
            return bounds ? rectsIntersect(bounds, cullRect) : true;
          })
        : layout.siblingToggles,
    [layout.siblingToggles, spatialIndex.siblingToggleBounds, cullRect, focusedSiblingToggleUnionId]
  );

  const visibleHubs = useMemo(
    () =>
      cullRect
        ? layout.hubs.filter((_, idx) => {
            const bounds = spatialIndex.hubBounds[idx];
            return bounds ? rectsIntersect(bounds, cullRect) : true;
          })
        : layout.hubs,
    [layout.hubs, spatialIndex.hubBounds, cullRect]
  );

  const focusedPersonId = focusedTarget?.kind === 'person' ? focusedTarget.id : null;
  const visibleNodes = useMemo(() => {
    if (!cullRect) {
      return preparedNodes;
    }
    const focusedIndex = focusedPersonId
      ? preparedNodes.findIndex((prepared) => prepared.node.person.id === focusedPersonId)
      : -1;
    const pinnedNeighborIds = new Set<string>();
    if (focusedIndex >= 0) {
      const prevNode = preparedNodes[focusedIndex - 1];
      const nextNode = preparedNodes[focusedIndex + 1];
      if (prevNode) {
        pinnedNeighborIds.add(prevNode.node.person.id);
      }
      if (nextNode) {
        pinnedNeighborIds.add(nextNode.node.person.id);
      }
    }
    const filtered = preparedNodes.filter((prepared, idx) => {
      const pid = prepared.node.person.id;
      if (
        pid === selectedPersonId ||
        pid === anchorPersonId ||
        pid === focusedPersonId ||
        kinshipPathPersonIds?.has(pid) ||
        pinnedNeighborIds.has(pid)
      ) {
        return true;
      }
      const bounds = spatialIndex.nodeBounds[idx];
      return bounds ? rectsIntersect(bounds, cullRect) : true;
    });
    if (filtered.length === 0 && preparedNodes.length > 0 && preparedNodes[0]) {
      return [preparedNodes[0]];
    }
    return filtered;
  }, [
    preparedNodes,
    spatialIndex.nodeBounds,
    cullRect,
    selectedPersonId,
    anchorPersonId,
    kinshipPathPersonIds,
    focusedPersonId,
  ]);

  return {
    visibleBuses,
    visibleHangingRails,
    visibleEarlyLossStrips,
    visibleSiblingToggles,
    visibleHubs,
    visibleNodes,
  };
}
