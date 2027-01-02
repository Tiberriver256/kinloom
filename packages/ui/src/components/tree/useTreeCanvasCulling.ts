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
  type LayoutSpatialIndex,
  querySpatialGridIndices,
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

function gatherByIndices<T>(items: readonly T[], indices: readonly number[]): T[] {
  const out: T[] = new Array<T>(indices.length);
  let write = 0;
  for (let i = 0; i < indices.length; i += 1) {
    const idx = indices[i];
    if (idx !== undefined) {
      const item = items[idx];
      if (item !== undefined) {
        out[write] = item;
        write += 1;
      }
    }
  }
  out.length = write;
  return out;
}

export function useCulledDiagramLayers(params: {
  readonly layout: ArchivalDiagramLayout;
  readonly preparedNodes: readonly PreparedDiagramNode[];
  readonly cullRect: DiagramBounds | null;
  readonly selectedPersonId: string | null;
  readonly anchorPersonId: string | null;
  readonly kinshipPathPersonIds: ReadonlySet<string> | null;
  readonly focusedTarget: FocusedCanvasTarget | null;
}): {
  readonly spatialIndex: LayoutSpatialIndex;
  readonly visibleBuses: ArchivalDiagramLayout['buses'];
  readonly visibleHangingRails: ArchivalDiagramLayout['hangingRails'];
  readonly visibleEarlyLossStrips: ArchivalDiagramLayout['earlyLossStrips'];
  readonly visibleSiblingToggles: ArchivalDiagramLayout['siblingToggles'];
  readonly visibleHubs: ArchivalDiagramLayout['hubs'];
  readonly visibleNodes: readonly PreparedDiagramNode[];
} {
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
        ? gatherByIndices(layout.buses, querySpatialGridIndices(spatialIndex.busGrid, cullRect))
        : layout.buses,
    [layout.buses, spatialIndex.busGrid, cullRect]
  );

  const visibleHangingRails = useMemo(
    () =>
      cullRect
        ? gatherByIndices(
            layout.hangingRails,
            querySpatialGridIndices(spatialIndex.hangingRailGrid, cullRect)
          )
        : layout.hangingRails,
    [layout.hangingRails, spatialIndex.hangingRailGrid, cullRect]
  );

  const focusedEarlyStripUnionId = focusedTarget?.kind === 'early-strip' ? focusedTarget.unionId : null;
  const visibleEarlyLossStrips = useMemo(() => {
    if (!cullRect) {
      return layout.earlyLossStrips;
    }
    const hitIndices = querySpatialGridIndices(spatialIndex.earlyLossStripGrid, cullRect);
    if (!focusedEarlyStripUnionId && !selectedPersonId) {
      return gatherByIndices(layout.earlyLossStrips, hitIndices);
    }
    const hitSet = new Set(hitIndices);
    for (let idx = 0; idx < layout.earlyLossStrips.length; idx += 1) {
      if (hitSet.has(idx)) {
        continue;
      }
      const strip = layout.earlyLossStrips[idx];
      if (!strip) {
        continue;
      }
      if (
        focusedEarlyStripUnionId === strip.unionId ||
        (selectedPersonId && spatialIndex.earlyLossStripPersonIds[idx]?.has(selectedPersonId))
      ) {
        hitIndices.push(idx);
      }
    }
    if (hitIndices.length > hitSet.size) {
      hitIndices.sort((a, b) => a - b);
    }
    return gatherByIndices(layout.earlyLossStrips, hitIndices);
  }, [
    layout.earlyLossStrips,
    spatialIndex.earlyLossStripGrid,
    spatialIndex.earlyLossStripPersonIds,
    cullRect,
    selectedPersonId,
    focusedEarlyStripUnionId,
  ]);

  const focusedSiblingToggleUnionId = focusedTarget?.kind === 'sibling-toggle' ? focusedTarget.unionId : null;
  const visibleSiblingToggles = useMemo(() => {
    if (!cullRect) {
      return layout.siblingToggles;
    }
    const hitIndices = querySpatialGridIndices(spatialIndex.siblingToggleGrid, cullRect);
    if (!focusedSiblingToggleUnionId) {
      return gatherByIndices(layout.siblingToggles, hitIndices);
    }
    const hitSet = new Set(hitIndices);
    for (let idx = 0; idx < layout.siblingToggles.length; idx += 1) {
      const toggle = layout.siblingToggles[idx];
      if (toggle && toggle.unionId === focusedSiblingToggleUnionId && !hitSet.has(idx)) {
        hitIndices.push(idx);
        hitIndices.sort((a, b) => a - b);
        break;
      }
    }
    return gatherByIndices(layout.siblingToggles, hitIndices);
  }, [layout.siblingToggles, spatialIndex.siblingToggleGrid, cullRect, focusedSiblingToggleUnionId]);

  const visibleHubs = useMemo(
    () =>
      cullRect
        ? gatherByIndices(layout.hubs, querySpatialGridIndices(spatialIndex.hubGrid, cullRect))
        : layout.hubs,
    [layout.hubs, spatialIndex.hubGrid, cullRect]
  );

  const focusedPersonId = focusedTarget?.kind === 'person' ? focusedTarget.id : null;
  const visibleNodes = useMemo(() => {
    if (!cullRect) {
      return preparedNodes;
    }
    const hitIndices = querySpatialGridIndices(spatialIndex.nodeGrid, cullRect);
    const hitSet = new Set(hitIndices);
    const pinIndex = (idx: number | undefined): void => {
      if (idx !== undefined && idx >= 0 && idx < preparedNodes.length && !hitSet.has(idx)) {
        hitSet.add(idx);
        hitIndices.push(idx);
      }
    };
    const indexById = spatialIndex.nodeIndexByPersonId;
    if (selectedPersonId) {
      pinIndex(indexById.get(selectedPersonId));
    }
    if (anchorPersonId) {
      pinIndex(indexById.get(anchorPersonId));
    }
    if (focusedPersonId) {
      const focusedIndex = indexById.get(focusedPersonId);
      if (focusedIndex !== undefined) {
        pinIndex(focusedIndex);
        pinIndex(focusedIndex - 1);
        pinIndex(focusedIndex + 1);
      }
    }
    if (kinshipPathPersonIds) {
      for (const pid of kinshipPathPersonIds) {
        pinIndex(indexById.get(pid));
      }
    }
    if (hitIndices.length === 0 && preparedNodes.length > 0 && preparedNodes[0]) {
      return [preparedNodes[0]];
    }
    if (hitIndices.length > 1) {
      hitIndices.sort((a, b) => a - b);
    }
    return gatherByIndices(preparedNodes, hitIndices);
  }, [
    preparedNodes,
    spatialIndex.nodeGrid,
    spatialIndex.nodeIndexByPersonId,
    cullRect,
    selectedPersonId,
    anchorPersonId,
    kinshipPathPersonIds,
    focusedPersonId,
  ]);

  return {
    spatialIndex,
    visibleBuses,
    visibleHangingRails,
    visibleEarlyLossStrips,
    visibleSiblingToggles,
    visibleHubs,
    visibleNodes,
  };
}
