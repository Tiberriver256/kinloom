import type { Person } from '@kinloom/core';
import type {
  KinshipLoomLabelPlacement,
  KinshipLoomNode,
  KinshipLoomSpotlight,
} from '../../lib/tree/kinshipLoomModel.js';
import type { ArchivalTreeModel } from '../../lib/tree/types.js';
import {
  computeMinimalSafeViewportDelta,
  FOCUS_RING_CLEARANCE_PX,
  measureSafeViewportInsets,
  prefersReducedMotion,
} from './safeViewportFocus.js';

export type LoomZoomMode = 'auto' | 'fit' | 'custom';

export const LOOM_MIN_ZOOM = 0.4;
export const LOOM_MAX_ZOOM = 2.4;
export const LOOM_ZOOM_STEP = 1.25;
export const LOOM_COMPACT_BREAKPOINT_PX = 639;
export const LOOM_MOBILE_DRAWER_BREAKPOINT_PX = 768;
export const LOOM_COMPACT_WIDTH = 440;
export const LOOM_COMPACT_HEIGHT = 660;
const LOOM_TARGET_SCREEN_HIT_RADIUS_PX = 24;
const LOOM_MAX_CLICK_SNAP_SCREEN_PX = 28;
const LOOM_LABEL_MIN_LEFT_X = 68;
const LOOM_LABEL_RIGHT_MARGIN = 12;
const LOOM_LABEL_GAP_X = 10;
const LOOM_LABEL_PAD_X = 6;
const LOOM_DOT_OBSTACLE_RADIUS = 12;

interface RectBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface LabelCandidate {
  readonly x: number;
  readonly y: number;
  readonly textAnchor: 'start' | 'end';
  readonly box: RectBox;
}

function rectsOverlap(a: RectBox, b: RectBox): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 - 2 < b.y1 && a.y1 + 2 > b.y0;
}

function boxCollidesWithOtherDot(
  box: RectBox,
  ownPersonId: string,
  nodes: readonly KinshipLoomNode[]
): boolean {
  const rSq = LOOM_DOT_OBSTACLE_RADIUS * LOOM_DOT_OBSTACLE_RADIUS;
  for (const other of nodes) {
    if (other.person.id === ownPersonId) {
      continue;
    }
    const closestX = Math.max(box.x0, Math.min(other.x, box.x1));
    const closestY = Math.max(box.y0, Math.min(other.y, box.y1));
    const dx = other.x - closestX;
    const dy = other.y - closestY;
    if (dx * dx + dy * dy < rSq) {
      return true;
    }
  }
  return false;
}

export function refineLoomLabelPlacements(params: {
  readonly base: ReadonlyMap<string, KinshipLoomLabelPlacement>;
  readonly nodes: readonly KinshipLoomNode[];
  readonly width: number;
  readonly height: number;
  readonly focalPersonId: string | null;
  readonly isSingleRestingFocal: boolean;
}): ReadonlyMap<string, KinshipLoomLabelPlacement> {
  const { base, nodes, width, height, focalPersonId, isSingleRestingFocal } = params;
  if (base.size === 0) {
    return base;
  }

  const nodeById = new Map(nodes.map((n) => [n.person.id, n]));
  const maxRightX = Math.max(LOOM_LABEL_MIN_LEFT_X + 60, width - LOOM_LABEL_RIGHT_MARGIN);
  const minY = 16;
  const maxY = Math.max(minY, height - 16);

  const orderedEntries = [...base.entries()].sort(([idA], [idB]) => {
    if (idA === focalPersonId) return -1;
    if (idB === focalPersonId) return 1;
    return 0;
  });

  const next = new Map<string, KinshipLoomLabelPlacement>();
  const placedBoxes: RectBox[] = [];

  for (const [pid, placement] of orderedEntries) {
    const node = nodeById.get(pid);
    if (!node) {
      next.set(pid, placement);
      continue;
    }

    const curBox: RectBox = {
      x0: placement.boxX,
      y0: placement.boxY,
      x1: placement.boxX + placement.width,
      y1: placement.boxY + placement.height,
    };
    const clipsRight =
      placement.textAnchor === 'start' &&
      (placement.x + placement.width > maxRightX || curBox.x1 > maxRightX);
    const clipsLeft = curBox.x0 < LOOM_LABEL_MIN_LEFT_X;
    const hitsDot = boxCollidesWithOtherDot(curBox, pid, nodes);
    const hitsPlaced = placedBoxes.some((existing) => rectsOverlap(existing, curBox));
    const needsRestingOffset = isSingleRestingFocal && pid === focalPersonId && !placement.hasLeader;

    if (!clipsRight && !clipsLeft && !hitsDot && !hitsPlaced && !needsRestingOffset) {
      placedBoxes.push(curBox);
      next.set(pid, placement);
      continue;
    }

    const preferEnd = node.x + LOOM_LABEL_GAP_X + placement.width > maxRightX;
    const sideOrder: readonly ('start' | 'end')[] = preferEnd
      ? ['end', 'start']
      : placement.textAnchor === 'end'
        ? ['end', 'start']
        : ['start', 'end'];

    const dyCandidates = needsRestingOffset
      ? node.y > 54
        ? [-22, 22, -44, 44, -66, 66, 0]
        : [22, -22, 44, -44, 66, -66, 0]
      : [0, -22, 22, -44, 44, -66, 66, -88, 88, -110, 110, -132, 132, -154, 154];
    const gapXCandidates = [LOOM_LABEL_GAP_X, LOOM_LABEL_GAP_X + 16, LOOM_LABEL_GAP_X + 36];

    let chosen: LabelCandidate | null = null;
    let fallbackNoBoxOverlap: LabelCandidate | null = null;

    outer: for (const gapX of gapXCandidates) {
      for (const dy of dyCandidates) {
        const candY = Math.round(Math.max(minY, Math.min(maxY, node.y + dy)) * 10) / 10;
        for (const side of sideOrder) {
          const candX = side === 'start' ? node.x + gapX : node.x - gapX;
          const candBoxX =
            side === 'start' ? candX - LOOM_LABEL_PAD_X / 2 : candX - placement.width + LOOM_LABEL_PAD_X / 2;
          if (candBoxX < LOOM_LABEL_MIN_LEFT_X || candBoxX + placement.width > maxRightX) {
            continue;
          }
          const candBoxY = candY - placement.height / 2;
          const candBox: RectBox = {
            x0: candBoxX,
            y0: candBoxY,
            x1: candBoxX + placement.width,
            y1: candBoxY + placement.height,
          };
          if (placedBoxes.some((existing) => rectsOverlap(existing, candBox))) {
            continue;
          }
          if (!fallbackNoBoxOverlap) {
            fallbackNoBoxOverlap = { x: candX, y: candY, textAnchor: side, box: candBox };
          }
          if (!boxCollidesWithOtherDot(candBox, pid, nodes)) {
            chosen = { x: candX, y: candY, textAnchor: side, box: candBox };
            break outer;
          }
        }
      }
    }

    const picked = chosen ?? fallbackNoBoxOverlap;
    if (picked) {
      placedBoxes.push(picked.box);
      next.set(pid, {
        ...placement,
        x: picked.x,
        y: picked.y,
        textAnchor: picked.textAnchor,
        boxX: picked.box.x0,
        boxY: picked.box.y0,
        hasLeader: Math.abs(picked.y - node.y) > 4,
      });
    } else {
      let sweepPicked: LabelCandidate | null = null;
      sweep: for (let y = maxY; y >= minY; y -= 22) {
        const candY = Math.round(y * 10) / 10;
        for (const side of sideOrder) {
          for (const gapX of gapXCandidates) {
            const rawX = side === 'start' ? node.x + gapX : node.x - gapX;
            const rawBoxX =
              side === 'start' ? rawX - LOOM_LABEL_PAD_X / 2 : rawX - placement.width + LOOM_LABEL_PAD_X / 2;
            const clampedBoxX = Math.max(
              LOOM_LABEL_MIN_LEFT_X,
              Math.min(maxRightX - placement.width, rawBoxX)
            );
            const clampedX =
              side === 'start'
                ? clampedBoxX + LOOM_LABEL_PAD_X / 2
                : clampedBoxX + placement.width - LOOM_LABEL_PAD_X / 2;
            const candBoxY = candY - placement.height / 2;
            const candBox: RectBox = {
              x0: clampedBoxX,
              y0: candBoxY,
              x1: clampedBoxX + placement.width,
              y1: candBoxY + placement.height,
            };
            if (!placedBoxes.some((existing) => rectsOverlap(existing, candBox))) {
              sweepPicked = { x: clampedX, y: candY, textAnchor: side, box: candBox };
              break sweep;
            }
          }
        }
      }
      if (sweepPicked) {
        placedBoxes.push(sweepPicked.box);
        next.set(pid, {
          ...placement,
          x: sweepPicked.x,
          y: sweepPicked.y,
          textAnchor: sweepPicked.textAnchor,
          boxX: sweepPicked.box.x0,
          boxY: sweepPicked.box.y0,
          hasLeader: Math.abs(sweepPicked.y - node.y) > 4 || Math.abs(sweepPicked.x - node.x) > 16,
        });
      } else {
        const fallbackSide: 'start' | 'end' = preferEnd ? 'end' : placement.textAnchor;
        const fallbackX = fallbackSide === 'start' ? node.x + LOOM_LABEL_GAP_X : node.x - LOOM_LABEL_GAP_X;
        const fallbackBoxX =
          fallbackSide === 'start'
            ? fallbackX - LOOM_LABEL_PAD_X / 2
            : fallbackX - placement.width + LOOM_LABEL_PAD_X / 2;
        const fallbackBox: RectBox = {
          x0: fallbackBoxX,
          y0: placement.boxY,
          x1: fallbackBoxX + placement.width,
          y1: placement.boxY + placement.height,
        };
        placedBoxes.push(fallbackBox);
        next.set(pid, {
          ...placement,
          x: fallbackX,
          textAnchor: fallbackSide,
          boxX: fallbackBox.x0,
          boxY: fallbackBox.y0,
        });
      }
    }
  }

  return next;
}

export function getInitialLoomZoomMode(): LoomZoomMode {
  return typeof window !== 'undefined' && window.innerWidth <= LOOM_MOBILE_DRAWER_BREAKPOINT_PX
    ? 'fit'
    : 'auto';
}

export function getIsCompactLoomViewport(): boolean {
  return typeof window !== 'undefined' && window.innerWidth <= LOOM_COMPACT_BREAKPOINT_PX;
}

export function resolveFocalPersonId(
  activeTraceId: string | null,
  nodes: readonly KinshipLoomNode[],
  pivotPersonId: string | null
): string | null {
  if (activeTraceId) {
    return activeTraceId;
  }
  const anchorNode = nodes.find((n) => n.isAnchor);
  if (anchorNode) {
    return anchorNode.person.id;
  }
  if (pivotPersonId && nodes.some((n) => n.person.id === pivotPersonId)) {
    return pivotPersonId;
  }
  return nodes[0]?.person.id ?? null;
}

export function computeVisibleLabelIds(params: {
  readonly nodes: readonly KinshipLoomNode[];
  readonly spotlight: KinshipLoomSpotlight | null;
  readonly activeTraceId: string | null;
  readonly focalPersonId: string | null;
  readonly isCompactViewport: boolean;
  readonly model: ArchivalTreeModel;
}): ReadonlySet<string> {
  const { nodes, spotlight, activeTraceId, focalPersonId, isCompactViewport, model } = params;
  const ids = new Set<string>();
  const showAll = nodes.length <= 24;
  if (isCompactViewport && !showAll) {
    if (activeTraceId && spotlight) {
      ids.add(activeTraceId);
      for (const pId of model.parentMap.get(activeTraceId) ?? []) {
        ids.add(pId);
      }
      for (const sId of model.spouseMap.get(activeTraceId) ?? []) {
        ids.add(sId);
      }
      for (const cId of (model.childMap.get(activeTraceId) ?? []).slice(0, 3)) {
        ids.add(cId);
      }
      return ids;
    }
    if (focalPersonId) {
      ids.add(focalPersonId);
    }
    const firstNode = nodes[0];
    const lastNode = nodes.at(-1);
    if (firstNode) {
      ids.add(firstNode.person.id);
    }
    if (lastNode) {
      ids.add(lastNode.person.id);
    }
    return ids;
  }
  for (const node of nodes) {
    const pid = node.person.id;
    const isLit = Boolean(spotlight?.highlightedPersonIds.has(pid));
    const isFocus = activeTraceId === pid;
    const isRestingFocal = focalPersonId === pid;
    if (isFocus || isLit || isRestingFocal || showAll) {
      ids.add(pid);
    }
  }
  return ids;
}

export function computeEffectiveHitRadius(params: {
  readonly isFitMode: boolean;
  readonly isCompactViewport: boolean;
  readonly layoutWidth: number;
  readonly zoomScale: number;
  readonly measuredSvgScale: number | null;
}): { readonly effectiveRenderedScale: number; readonly hitRadius: number } {
  const { isFitMode, isCompactViewport, layoutWidth, zoomScale, measuredSvgScale } = params;
  const fallbackScale = isFitMode
    ? isCompactViewport && typeof window !== 'undefined'
      ? Math.max(0.4, Math.min(1, (window.innerWidth - 68) / layoutWidth))
      : 1
    : zoomScale;
  const effectiveRenderedScale =
    isFitMode && measuredSvgScale !== null && measuredSvgScale > 0 ? measuredSvgScale : fallbackScale;
  const hitRadius = Math.max(
    8,
    Math.min(
      34,
      Math.round((LOOM_TARGET_SCREEN_HIT_RADIUS_PX / Math.max(0.35, effectiveRenderedScale)) * 10) / 10
    )
  );
  return { effectiveRenderedScale, hitRadius };
}

export function findClickedLoomPerson(params: {
  readonly svg: SVGSVGElement | null;
  readonly clientX: number;
  readonly clientY: number;
  readonly layoutWidth: number;
  readonly layoutHeight: number;
  readonly nodes: readonly KinshipLoomNode[];
  readonly labelPlacements: ReadonlyMap<string, KinshipLoomLabelPlacement>;
  readonly nodeById: ReadonlyMap<string, KinshipLoomNode>;
}): { readonly person: Person; readonly snappedToNode: boolean } | null {
  const { svg, clientX, clientY, layoutWidth, layoutHeight, nodes, labelPlacements, nodeById } = params;
  if (!svg || nodes.length === 0) {
    return null;
  }
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  const scaleX = rect.width / layoutWidth;
  const scaleY = rect.height / layoutHeight;
  const clickSvgX = (clientX - rect.left) / scaleX;
  const clickSvgY = (clientY - rect.top) / scaleY;

  let nearestNode: KinshipLoomNode | null = null;
  let nearestDist = Number.POSITIVE_INFINITY;
  for (const node of nodes) {
    const dx = (node.x - clickSvgX) * scaleX;
    const dy = (node.y - clickSvgY) * scaleY;
    const dist = Math.hypot(dx, dy);
    if (dist <= LOOM_MAX_CLICK_SNAP_SCREEN_PX && dist < nearestDist) {
      nearestDist = dist;
      nearestNode = node;
    }
  }
  if (nearestNode) {
    return { person: nearestNode.person, snappedToNode: true };
  }

  for (const [pid, placement] of labelPlacements.entries()) {
    if (
      clickSvgX >= placement.boxX - 4 &&
      clickSvgX <= placement.boxX + placement.width + 4 &&
      clickSvgY >= placement.boxY - 4 &&
      clickSvgY <= placement.boxY + placement.height + 4
    ) {
      const matched = nodeById.get(pid);
      if (matched) {
        return { person: matched.person, snappedToNode: false };
      }
    }
  }
  return null;
}

export function scrollSelectedLoomNodeIntoView(params: {
  readonly selectedPersonId: string | null;
  readonly focusedPersonId?: string | null | undefined;
  readonly labelPlacements?: ReadonlyMap<string, KinshipLoomLabelPlacement> | undefined;
  readonly wrap: HTMLDivElement | null;
  readonly svg: SVGSVGElement | null;
  readonly nodes: readonly KinshipLoomNode[];
  readonly layoutWidth: number;
  readonly layoutHeight: number;
  readonly zoomScale: number;
}): void {
  const {
    selectedPersonId,
    focusedPersonId = null,
    labelPlacements,
    wrap,
    svg,
    nodes,
    layoutWidth,
    layoutHeight,
    zoomScale,
  } = params;
  const targetPersonId = focusedPersonId ?? selectedPersonId;
  if (!targetPersonId || typeof window === 'undefined' || !wrap || !svg) {
    return;
  }
  const targetNode = nodes.find((n) => n.person.id === targetPersonId);
  if (!targetNode) {
    return;
  }
  const svgRect = svg.getBoundingClientRect();
  const wrapRect = wrap.getBoundingClientRect();
  const viewportWidth = wrap.clientWidth > 0 ? wrap.clientWidth : wrapRect.width || window.innerWidth;
  const viewportHeight =
    typeof wrap.clientHeight === 'number' && wrap.clientHeight > 0
      ? wrap.clientHeight
      : wrapRect.height || window.innerHeight;

  const insets = measureSafeViewportInsets({
    container: wrap,
    viewportWidth,
    viewportHeight,
    includeDrawer: true,
    defaultTop: 16,
    defaultRight: viewportWidth <= LOOM_COMPACT_BREAKPOINT_PX ? 64 : 76,
    defaultBottom: viewportWidth <= LOOM_COMPACT_BREAKPOINT_PX ? 24 : 20,
    defaultLeft: 16,
  });

  const scaleX = svgRect.width > 0 ? svgRect.width / layoutWidth : zoomScale;
  const scaleY = svgRect.height > 0 ? svgRect.height / layoutHeight : zoomScale;
  const svgOffsetTopInWrap = svgRect.top - wrapRect.top + wrap.scrollTop;
  const svgOffsetLeftInWrap = svgRect.left - wrapRect.left + wrap.scrollLeft;

  const dotContentX = svgOffsetLeftInWrap + targetNode.x * scaleX;
  const dotContentY = svgOffsetTopInWrap + targetNode.y * scaleY;
  const dotPad = Math.max(12, 10 * Math.max(scaleX, scaleY));

  let contentLeft = dotContentX - dotPad;
  let contentRight = dotContentX + dotPad;
  let contentTop = dotContentY - dotPad;
  let contentBottom = dotContentY + dotPad;

  const placement = labelPlacements?.get(targetPersonId);
  if (placement) {
    contentLeft = Math.min(
      contentLeft,
      svgOffsetLeftInWrap + placement.boxX * scaleX - FOCUS_RING_CLEARANCE_PX
    );
    contentRight = Math.max(
      contentRight,
      svgOffsetLeftInWrap + (placement.boxX + placement.width) * scaleX + FOCUS_RING_CLEARANCE_PX
    );
    contentTop = Math.min(contentTop, svgOffsetTopInWrap + placement.boxY * scaleY - FOCUS_RING_CLEARANCE_PX);
    contentBottom = Math.max(
      contentBottom,
      svgOffsetTopInWrap + (placement.boxY + placement.height) * scaleY + FOCUS_RING_CLEARANCE_PX
    );
  }

  const screenRect = {
    left: contentLeft - wrap.scrollLeft,
    right: contentRight - wrap.scrollLeft,
    top: contentTop - wrap.scrollTop,
    bottom: contentBottom - wrap.scrollTop,
  };
  const { dx, dy } = computeMinimalSafeViewportDelta(screenRect, insets);
  if (dx === 0 && dy === 0) {
    return;
  }

  let targetScrollLeft = Math.max(0, Math.round(wrap.scrollLeft - dx));
  let targetScrollTop = Math.max(0, Math.round(wrap.scrollTop - dy));
  if (typeof wrap.scrollWidth === 'number' && wrap.scrollWidth > viewportWidth) {
    targetScrollLeft = Math.min(targetScrollLeft, Math.max(0, wrap.scrollWidth - viewportWidth));
  }
  if (typeof wrap.scrollHeight === 'number' && wrap.scrollHeight > viewportHeight) {
    targetScrollTop = Math.min(targetScrollTop, Math.max(0, wrap.scrollHeight - viewportHeight));
  }

  if (typeof wrap.scrollTo === 'function') {
    wrap.scrollTo({
      top: targetScrollTop,
      left: targetScrollLeft,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  } else {
    wrap.scrollTop = targetScrollTop;
    wrap.scrollLeft = targetScrollLeft;
  }
}

export function sortLoomNodesForRender(
  nodes: readonly KinshipLoomNode[],
  focalPersonId: string | null,
  visibleLabelIds: ReadonlySet<string>
): ReadonlyArray<{ readonly node: KinshipLoomNode; readonly idx: number }> {
  const rank = (pid: string): number => (pid === focalPersonId ? 2 : visibleLabelIds.has(pid) ? 1 : 0);
  return nodes
    .map((node, idx) => ({ node, idx }))
    .sort((a, b) => rank(a.node.person.id) - rank(b.node.person.id) || a.idx - b.idx);
}

export function sortLoomLabelsForRender(
  nodes: readonly KinshipLoomNode[],
  labelPlacements: ReadonlyMap<string, KinshipLoomLabelPlacement>,
  activeTraceId: string | null,
  focalPersonId: string | null
): readonly KinshipLoomNode[] {
  const rank = (pid: string): number => (pid === activeTraceId ? 2 : pid === focalPersonId ? 1 : 0);
  return nodes
    .filter((node) => labelPlacements.has(node.person.id))
    .sort((a, b) => rank(a.person.id) - rank(b.person.id));
}

export function computePinchDistance(touches: React.TouchList): number | null {
  if (touches.length !== 2) {
    return null;
  }
  const t0 = touches[0];
  const t1 = touches[1];
  if (!t0 || !t1) {
    return null;
  }
  return Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
}

export function computePinchZoomScale(
  pinch: { readonly initialDist: number; readonly initialScale: number } | null,
  touches: React.TouchList
): number | null {
  if (!pinch || pinch.initialDist <= 10) {
    return null;
  }
  const dist = computePinchDistance(touches);
  if (dist === null) {
    return null;
  }
  return Math.max(
    LOOM_MIN_ZOOM,
    Math.min(LOOM_MAX_ZOOM, Math.round(pinch.initialScale * (dist / pinch.initialDist) * 100) / 100)
  );
}
