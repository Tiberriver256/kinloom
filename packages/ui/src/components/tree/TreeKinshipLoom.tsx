import type { Person } from '@kinloom/core';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatCardLifespan } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import {
  computeKinshipLoomLabelPlacements,
  computeKinshipLoomLayout,
  computeKinshipLoomSpotlight,
  type KinshipLoomLabelPlacement,
  type KinshipLoomNode,
  type KinshipLoomThread,
} from '../../lib/tree/kinshipLoomModel.js';
import type { ArchivalTreeModel } from '../../lib/tree/types.js';
import controlStyles from '../../styles/Controls.module.css';
import loomStyles from './TreeKinshipLoom.module.css';

type LoomZoomMode = 'auto' | 'fit' | 'custom';

const LOOM_MIN_ZOOM = 0.4;
const LOOM_MAX_ZOOM = 2.4;
const LOOM_ZOOM_STEP = 1.25;
const LOOM_COMPACT_BREAKPOINT_PX = 639;
const LOOM_MOBILE_DRAWER_BREAKPOINT_PX = 768;
const LOOM_COMPACT_WIDTH = 440;
const LOOM_COMPACT_HEIGHT = 660;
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

function refineLoomLabelPlacements(params: {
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

function getInitialLoomZoomMode(): LoomZoomMode {
  return typeof window !== 'undefined' && window.innerWidth <= LOOM_MOBILE_DRAWER_BREAKPOINT_PX
    ? 'fit'
    : 'auto';
}

function getIsCompactLoomViewport(): boolean {
  return typeof window !== 'undefined' && window.innerWidth <= LOOM_COMPACT_BREAKPOINT_PX;
}

const KinshipLoomThreadItem: React.FC<{
  readonly thread: KinshipLoomThread;
  readonly isLit: boolean;
}> = React.memo(({ thread, isLit }) => (
  <path
    d={thread.path}
    data-lit={isLit ? 'true' : 'false'}
    className={cx(
      loomStyles,
      `kinship-loom-thread kind-${thread.kind}${thread.isCrossBranch ? ' is-cross-branch' : ''}${isLit ? ' is-lit' : ''}`
    )}
  />
));

const KinshipLoomNodeItem: React.FC<{
  readonly node: KinshipLoomNode;
  readonly index: number;
  readonly isSelected: boolean;
  readonly isLit: boolean;
  readonly isFocus: boolean;
  readonly isRestingFocal: boolean;
  readonly hitRadius: number;
  readonly placement: KinshipLoomLabelPlacement | undefined;
  readonly onRegisterRef: (index: number, el: SVGGElement | null) => void;
  readonly onHoverStart: (personId: string) => void;
  readonly onHoverEnd: (personId: string) => void;
  readonly onFocusStart: (personId: string) => void;
  readonly onFocusEnd: (personId: string) => void;
  readonly onNodeFallbackClick: (person: Person, e: React.MouseEvent<SVGGElement>) => void;
  readonly onKeyDown: (e: React.KeyboardEvent<SVGGElement>, index: number, person: Person) => void;
}> = React.memo(
  ({
    node,
    index,
    isSelected,
    isLit,
    isFocus,
    isRestingFocal,
    hitRadius,
    placement,
    onRegisterRef,
    onHoverStart,
    onHoverEnd,
    onFocusStart,
    onFocusEnd,
    onNodeFallbackClick,
    onKeyDown,
  }) => {
    const pid = node.person.id;
    const lifespan = formatCardLifespan(node.person);
    const relBoxX = placement ? Math.round((placement.boxX - node.x) * 10) / 10 : 7;
    const relBoxY = placement ? Math.round((placement.boxY - node.y) * 10) / 10 : -8;
    const bridgeMinX = placement ? Math.min(-8, relBoxX) : 0;
    const bridgeMinY = placement ? Math.min(-8, relBoxY) : 0;
    const bridgeMaxX = placement ? Math.max(8, relBoxX + placement.width) : 0;
    const bridgeMaxY = placement ? Math.max(8, relBoxY + placement.height) : 0;

    return (
      <g
        ref={(el) => {
          onRegisterRef(index, el);
        }}
        transform={`translate(${node.x}, ${node.y})`}
        role="button"
        tabIndex={0}
        aria-label={`${node.person.full_name} (${lifespan})`}
        aria-pressed={isSelected}
        data-person-id={pid}
        data-lit={isLit ? 'true' : 'false'}
        className={cx(
          loomStyles,
          `kinship-loom-node${isLit ? ' is-lit' : ''}${isFocus ? ' is-focus' : ''}${node.isAnchor ? ' is-anchor' : ''}${isRestingFocal ? ' is-resting-focal' : ''}`
        )}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') {
            onHoverStart(pid);
          }
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') {
            onHoverEnd(pid);
          }
        }}
        onFocus={() => {
          onFocusStart(pid);
        }}
        onBlur={() => {
          onFocusEnd(pid);
        }}
        onClick={(e) => {
          onNodeFallbackClick(node.person, e);
        }}
        onKeyDown={(e) => {
          onKeyDown(e, index, node.person);
        }}
      >
        <circle r={hitRadius} pointerEvents="none" className={cx(loomStyles, 'kinship-loom-hit-target')} />
        {placement && (
          <rect
            x={bridgeMinX}
            y={bridgeMinY}
            width={bridgeMaxX - bridgeMinX}
            height={bridgeMaxY - bridgeMinY}
            pointerEvents="none"
            className={cx(loomStyles, 'kinship-loom-hit-target kinship-loom-hit-bridge')}
          />
        )}
        <circle r={isFocus ? 7 : node.isAnchor ? 6.5 : 5} className={cx(loomStyles, 'kinship-loom-dot')} />
      </g>
    );
  }
);

export interface TreeKinshipLoomProps {
  readonly model: ArchivalTreeModel;
  readonly selectedPersonId: string | null;
  readonly familyLabel: string;
  readonly onSelectPerson: (person: Person, fromKeyboard: boolean) => void;
  readonly onReturnToChart?: () => void;
  readonly onSwitchToRoll?: () => void;
}

export const TreeKinshipLoom: React.FC<TreeKinshipLoomProps> = ({
  model,
  selectedPersonId,
  familyLabel,
  onSelectPerson,
}) => {
  const [hoverPreview, setHoverPreview] = useState<{
    readonly personId: string;
    readonly selectionKey: string | null;
  } | null>(null);
  const [focusPreview, setFocusPreview] = useState<{
    readonly personId: string;
    readonly selectionKey: string | null;
  } | null>(null);
  const [zoomMode, setZoomMode] = useState<LoomZoomMode>(getInitialLoomZoomMode);
  const [zoomScale, setZoomScale] = useState<number>(1);
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(getIsCompactLoomViewport);
  const [measuredSvgScale, setMeasuredSvgScale] = useState<number | null>(null);
  const nodeRefs = useRef<Array<SVGGElement | null>>([]);
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const pointerInteractionRef = useRef<boolean>(false);
  const pinchStateRef = useRef<{ initialDist: number; initialScale: number } | null>(null);

  const hoveredPersonId =
    hoverPreview && hoverPreview.selectionKey === selectedPersonId ? hoverPreview.personId : null;
  const focusedPersonId =
    focusPreview && focusPreview.selectionKey === selectedPersonId ? focusPreview.personId : null;

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const handleResize = (): void => {
      setIsCompactViewport(window.innerWidth <= LOOM_COMPACT_BREAKPOINT_PX);
    };
    window.addEventListener('resize', handleResize);
    return (): void => {
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  const layout = useMemo(
    () =>
      isCompactViewport
        ? computeKinshipLoomLayout({ model, width: LOOM_COMPACT_WIDTH, height: LOOM_COMPACT_HEIGHT })
        : computeKinshipLoomLayout({ model }),
    [model, isCompactViewport]
  );

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || layout.width <= 0) {
      return undefined;
    }
    const syncScale = (): void => {
      const rect = svg.getBoundingClientRect();
      if (rect.width > 0) {
        setMeasuredSvgScale(rect.width / layout.width);
      }
    };
    syncScale();
    if (typeof ResizeObserver !== 'function') {
      return undefined;
    }
    const observer = new ResizeObserver(syncScale);
    observer.observe(svg);
    return (): void => {
      observer.disconnect();
    };
  }, [layout.width, zoomMode, zoomScale]);

  const activeTraceId = focusedPersonId ?? hoveredPersonId ?? selectedPersonId;

  const spotlight = useMemo(() => computeKinshipLoomSpotlight(model, activeTraceId), [model, activeTraceId]);

  const nodeById = useMemo(() => new Map(layout.nodes.map((n) => [n.person.id, n])), [layout.nodes]);

  const activeTracePerson = useMemo(
    () => (activeTraceId ? (nodeById.get(activeTraceId)?.person ?? null) : null),
    [nodeById, activeTraceId]
  );

  const focalPersonId = useMemo(() => {
    if (activeTraceId) {
      return activeTraceId;
    }
    const anchorNode = layout.nodes.find((n) => n.isAnchor);
    if (anchorNode) {
      return anchorNode.person.id;
    }
    if (model.pivotPersonId && layout.nodes.some((n) => n.person.id === model.pivotPersonId)) {
      return model.pivotPersonId;
    }
    return layout.nodes[0]?.person.id ?? null;
  }, [activeTraceId, layout.nodes, model.pivotPersonId]);

  const visibleLabelIds = useMemo(() => {
    const ids = new Set<string>();
    const showAll = layout.nodes.length <= 24;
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
      const firstNode = layout.nodes[0];
      const lastNode = layout.nodes.at(-1);
      if (firstNode) {
        ids.add(firstNode.person.id);
      }
      if (lastNode) {
        ids.add(lastNode.person.id);
      }
      return ids;
    }
    for (const node of layout.nodes) {
      const pid = node.person.id;
      const isLit = Boolean(spotlight?.highlightedPersonIds.has(pid));
      const isFocus = activeTraceId === pid;
      const isRestingFocal = focalPersonId === pid;
      if (isFocus || isLit || isRestingFocal || showAll) {
        ids.add(pid);
      }
    }
    return ids;
  }, [
    layout.nodes,
    spotlight,
    activeTraceId,
    focalPersonId,
    isCompactViewport,
    model.parentMap,
    model.spouseMap,
    model.childMap,
  ]);

  const labelPlacements = useMemo(() => {
    const base = computeKinshipLoomLabelPlacements({
      nodes: layout.nodes,
      visiblePersonIds: visibleLabelIds,
      width: layout.width,
      height: layout.height,
      priorityPersonId: focalPersonId,
    });
    return refineLoomLabelPlacements({
      base,
      nodes: layout.nodes,
      width: layout.width,
      height: layout.height,
      focalPersonId,
      isSingleRestingFocal: spotlight === null && focalPersonId !== null && visibleLabelIds.size === 1,
    });
  }, [layout.nodes, visibleLabelIds, layout.width, layout.height, focalPersonId, spotlight]);

  // On mobile (<= 768px), pan/scroll the selected node into the upper unobstructed band (y=145..490) above Focus Drawer
  useEffect(() => {
    if (
      !selectedPersonId ||
      typeof window === 'undefined' ||
      window.innerWidth > LOOM_MOBILE_DRAWER_BREAKPOINT_PX
    ) {
      return;
    }
    const wrap = scrollWrapRef.current;
    const svg = svgRef.current;
    if (!wrap || !svg) {
      return;
    }
    const selectedNode = layout.nodes.find((n) => n.person.id === selectedPersonId);
    if (!selectedNode) {
      return;
    }
    const svgRect = svg.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const scaleX = svgRect.width > 0 ? svgRect.width / layout.width : zoomScale;
    const scaleY = svgRect.height > 0 ? svgRect.height / layout.height : zoomScale;

    const targetViewportY = Math.min(340, Math.max(180, window.innerHeight * 0.34));
    const desiredOffsetInWrap = Math.max(48, targetViewportY - wrapRect.top);
    const svgOffsetTopInWrap = svgRect.top - wrapRect.top + wrap.scrollTop;
    const svgOffsetLeftInWrap = svgRect.left - wrapRect.left + wrap.scrollLeft;

    const nodeContentY = svgOffsetTopInWrap + selectedNode.y * scaleY;
    const nodeContentX = svgOffsetLeftInWrap + selectedNode.x * scaleX;

    const targetScrollTop = Math.max(0, Math.round(nodeContentY - desiredOffsetInWrap));
    const targetScrollLeft = Math.max(0, Math.round(nodeContentX - wrap.clientWidth / 2));

    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (typeof wrap.scrollTo === 'function') {
      wrap.scrollTo({
        top: targetScrollTop,
        left: targetScrollLeft,
        behavior: prefersReduced ? 'auto' : 'smooth',
      });
    } else {
      wrap.scrollTop = targetScrollTop;
      wrap.scrollLeft = targetScrollLeft;
    }
  }, [selectedPersonId, layout.nodes, layout.width, layout.height, zoomScale]);

  const registerNodeRef = useCallback((index: number, el: SVGGElement | null): void => {
    nodeRefs.current[index] = el;
  }, []);

  const handleHoverStart = useCallback(
    (personId: string): void => {
      setHoverPreview({ personId, selectionKey: selectedPersonId });
    },
    [selectedPersonId]
  );

  const handleHoverEnd = useCallback((personId: string): void => {
    setHoverPreview((cur) => (cur?.personId === personId ? null : cur));
  }, []);

  const handleFocusStart = useCallback(
    (personId: string): void => {
      if (pointerInteractionRef.current) {
        return;
      }
      setFocusPreview({ personId, selectionKey: selectedPersonId });
    },
    [selectedPersonId]
  );

  const handleFocusEnd = useCallback((personId: string): void => {
    setFocusPreview((cur) => (cur?.personId === personId ? null : cur));
  }, []);

  const handleNodeFallbackClick = useCallback(
    (person: Person, e: React.MouseEvent<SVGGElement>): void => {
      const svg = svgRef.current;
      const rect = svg?.getBoundingClientRect();
      // In real browsers with layout geometry, let the click bubble to the SVG nearest-node resolver.
      if (rect && rect.width > 0 && rect.height > 0) {
        return;
      }
      e.stopPropagation();
      onSelectPerson(person, false);
    },
    [onSelectPerson]
  );

  const handleSvgClick = useCallback(
    (e: React.MouseEvent<SVGSVGElement>): void => {
      const svg = svgRef.current;
      if (!svg || layout.nodes.length === 0) {
        return;
      }
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return;
      }
      const scaleX = rect.width / layout.width;
      const scaleY = rect.height / layout.height;
      const clickSvgX = (e.clientX - rect.left) / scaleX;
      const clickSvgY = (e.clientY - rect.top) / scaleY;

      let nearestNode: KinshipLoomNode | null = null;
      let nearestDist = Number.POSITIVE_INFINITY;
      for (const node of layout.nodes) {
        const dx = (node.x - clickSvgX) * scaleX;
        const dy = (node.y - clickSvgY) * scaleY;
        const dist = Math.hypot(dx, dy);
        if (dist <= LOOM_MAX_CLICK_SNAP_SCREEN_PX && dist < nearestDist) {
          nearestDist = dist;
          nearestNode = node;
        }
      }
      if (nearestNode) {
        setHoverPreview(null);
        setFocusPreview(null);
        onSelectPerson(nearestNode.person, false);
        return;
      }

      // If the tap landed on an offset label pill away from its dot, select that node.
      for (const [pid, placement] of labelPlacements.entries()) {
        if (
          clickSvgX >= placement.boxX - 4 &&
          clickSvgX <= placement.boxX + placement.width + 4 &&
          clickSvgY >= placement.boxY - 4 &&
          clickSvgY <= placement.boxY + placement.height + 4
        ) {
          const matched = nodeById.get(pid);
          if (matched) {
            onSelectPerson(matched.person, false);
            return;
          }
        }
      }
    },
    [layout.nodes, nodeById, layout.width, layout.height, labelPlacements, onSelectPerson]
  );

  const handleNodeKeyDown = useCallback(
    (e: React.KeyboardEvent<SVGGElement>, index: number, person: Person) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelectPerson(person, true);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = (index + 1) % layout.nodes.length;
        nodeRefs.current[nextIdx]?.focus();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIdx = (index - 1 + layout.nodes.length) % layout.nodes.length;
        nodeRefs.current[prevIdx]?.focus();
      } else if (e.key === 'Escape') {
        setHoverPreview(null);
        setFocusPreview(null);
      }
    },
    [layout.nodes.length, onSelectPerson]
  );

  const handleZoomIn = useCallback(() => {
    setZoomMode('custom');
    setZoomScale((prev) => Math.min(LOOM_MAX_ZOOM, Math.round(prev * LOOM_ZOOM_STEP * 100) / 100));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoomMode('custom');
    setZoomScale((prev) => Math.max(LOOM_MIN_ZOOM, Math.round((prev / LOOM_ZOOM_STEP) * 100) / 100));
  }, []);

  const handleToggleFit = useCallback(() => {
    setZoomScale(1);
    setZoomMode((cur) => (cur === 'fit' ? 'auto' : 'fit'));
  }, []);

  const hasSpotlight = spotlight !== null;
  const isFitMode = zoomMode === 'fit';
  const fallbackScale = isFitMode
    ? isCompactViewport && typeof window !== 'undefined'
      ? Math.max(0.4, Math.min(1, (window.innerWidth - 68) / layout.width))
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
  const svgStyle: React.CSSProperties | undefined = isFitMode
    ? undefined
    : {
        width: `${Math.round(layout.width * zoomScale)}px`,
        height: `${Math.round(layout.height * zoomScale)}px`,
      };
  const zoomBtnClass = joinClasses(cx(controlStyles, 'pill-btn'), cx(loomStyles, 'kinship-loom-zoom-btn'));

  return (
    <section
      className={cx(loomStyles, 'kinship-loom-shell')}
      aria-label={`${familyLabel} Kinship Loom birth-year constellation`}
      data-zoom-mode={zoomMode}
      data-zoom-scale={String(zoomScale)}
      data-has-selection={selectedPersonId ? 'true' : undefined}
    >
      <div
        className={cx(
          loomStyles,
          `kinship-loom-bar${activeTracePerson && spotlight ? ' has-active-trace' : ''}`
        )}
      >
        <div className={cx(loomStyles, 'kinship-loom-meta')}>
          <span className={cx(loomStyles, 'kinship-loom-title')}>Kinship Loom</span>
          <span className={cx(loomStyles, 'kinship-loom-span')}>
            {layout.minYear}–{layout.maxYear} · {layout.nodes.length}{' '}
            {layout.nodes.length === 1 ? 'person' : 'people'}
          </span>
          {activeTracePerson && spotlight ? (
            <span className={cx(loomStyles, 'kinship-loom-trace')}>
              {!isCompactViewport && (
                <span className={cx(loomStyles, 'kinship-loom-trace-prefix')}>Trace My Thread: </span>
              )}
              <strong>{activeTracePerson.full_name}</strong> ({formatCardLifespan(activeTracePerson)}){' · '}
              {spotlight.ancestorCount} {spotlight.ancestorCount === 1 ? 'ancestor' : 'ancestors'},{' '}
              {spotlight.descendantCount} {spotlight.descendantCount === 1 ? 'descendant' : 'descendants'}
            </span>
          ) : (
            <span className={cx(loomStyles, 'kinship-loom-hint')}>
              Select any person to trace their thread
            </span>
          )}
        </div>
      </div>

      {isCompactViewport && !activeTracePerson && (
        <div className={cx(loomStyles, 'kinship-loom-mobile-legend')}>
          <span>Tap a dot to trace</span>
          <span className={cx(loomStyles, 'kinship-loom-legend-key')} aria-hidden="true">
            <span>— Parent</span>
            <span>┄ Spouse</span>
          </span>
        </div>
      )}

      <div className={cx(loomStyles, 'kinship-loom-viewport')}>
        <div
          ref={scrollWrapRef}
          className={cx(loomStyles, 'kinship-loom-canvas-wrap')}
          onTouchStart={(e) => {
            if (e.touches.length === 2) {
              const t0 = e.touches[0];
              const t1 = e.touches[1];
              if (t0 && t1) {
                pinchStateRef.current = {
                  initialDist: Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY),
                  initialScale: effectiveRenderedScale,
                };
              }
            }
          }}
          onTouchMove={(e) => {
            const pinch = pinchStateRef.current;
            if (pinch && e.touches.length === 2 && pinch.initialDist > 10) {
              const t0 = e.touches[0];
              const t1 = e.touches[1];
              if (t0 && t1) {
                const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
                const nextScale = Math.max(
                  LOOM_MIN_ZOOM,
                  Math.min(
                    LOOM_MAX_ZOOM,
                    Math.round(pinch.initialScale * (dist / pinch.initialDist) * 100) / 100
                  )
                );
                setZoomMode('custom');
                setZoomScale(nextScale);
              }
            }
          }}
          onTouchEnd={(e) => {
            if (e.touches.length < 2) {
              pinchStateRef.current = null;
            }
          }}
        >
          <svg
            ref={svgRef}
            className={cx(
              loomStyles,
              `kinship-loom-svg${hasSpotlight ? ' has-spotlight' : ''}${isFitMode ? ' is-fit' : ''}`
            )}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            style={svgStyle}
            role="group"
            aria-label={`${familyLabel} birth-year river constellation (${layout.minYear}–${layout.maxYear})`}
            onPointerDown={() => {
              pointerInteractionRef.current = true;
            }}
            onKeyDown={() => {
              pointerInteractionRef.current = false;
            }}
            onClick={handleSvgClick}
          >
            <g className={cx(loomStyles, 'kinship-loom-axis')}>
              {layout.decadeTicks.map((tick) => (
                <g key={tick.year} transform={`translate(0, ${tick.y})`}>
                  <line
                    x1={64}
                    y1={0}
                    x2={layout.width - 24}
                    y2={0}
                    className={cx(loomStyles, 'kinship-loom-gridline')}
                  />
                  <text x={56} y={4} textAnchor="end" className={cx(loomStyles, 'kinship-loom-year-label')}>
                    {tick.year}
                  </text>
                </g>
              ))}
            </g>

            <g className={cx(loomStyles, 'kinship-loom-threads')}>
              {layout.threads.map((thread) => (
                <KinshipLoomThreadItem
                  key={thread.id}
                  thread={thread}
                  isLit={Boolean(
                    spotlight?.highlightedPersonIds.has(thread.fromPersonId) &&
                      spotlight.highlightedPersonIds.has(thread.toPersonId)
                  )}
                />
              ))}
            </g>

            <g className={cx(loomStyles, 'kinship-loom-nodes')}>
              {layout.nodes
                .map((node, idx) => ({ node, idx }))
                .sort((a, b) => {
                  const rank = (pid: string): number =>
                    pid === focalPersonId ? 2 : visibleLabelIds.has(pid) ? 1 : 0;
                  return rank(a.node.person.id) - rank(b.node.person.id) || a.idx - b.idx;
                })
                .map(({ node, idx }) => {
                  const pid = node.person.id;
                  return (
                    <KinshipLoomNodeItem
                      key={pid}
                      node={node}
                      index={idx}
                      isSelected={selectedPersonId === pid}
                      isLit={Boolean(spotlight?.highlightedPersonIds.has(pid))}
                      isFocus={activeTraceId === pid}
                      isRestingFocal={!hasSpotlight && focalPersonId === pid}
                      hitRadius={hitRadius}
                      placement={labelPlacements.get(pid)}
                      onRegisterRef={registerNodeRef}
                      onHoverStart={handleHoverStart}
                      onHoverEnd={handleHoverEnd}
                      onFocusStart={handleFocusStart}
                      onFocusEnd={handleFocusEnd}
                      onNodeFallbackClick={handleNodeFallbackClick}
                      onKeyDown={handleNodeKeyDown}
                    />
                  );
                })}
            </g>

            <g className={cx(loomStyles, 'kinship-loom-labels')} pointerEvents="none">
              {layout.nodes
                .filter((node) => labelPlacements.has(node.person.id))
                .sort((a, b) => {
                  const rank = (pid: string): number =>
                    pid === activeTraceId ? 2 : pid === focalPersonId ? 1 : 0;
                  return rank(a.person.id) - rank(b.person.id);
                })
                .map((node) => {
                  const pid = node.person.id;
                  const placement = labelPlacements.get(pid);
                  if (!placement) {
                    return null;
                  }
                  const isLit = Boolean(spotlight?.highlightedPersonIds.has(pid));
                  const isFocus = activeTraceId === pid;
                  const isRestingFocal = !hasSpotlight && focalPersonId === pid;
                  return (
                    // biome-ignore lint/a11y/noStaticElementInteractions: keyboard interaction is handled by the focusable node button; label layer delegates fallback clicks in jsdom
                    <g
                      key={`lbl-${pid}`}
                      data-label-person-id={pid}
                      className={cx(
                        loomStyles,
                        `kinship-loom-node${isLit ? ' is-lit' : ''}${isFocus ? ' is-focus' : ''}${node.isAnchor ? ' is-anchor' : ''}${isRestingFocal ? ' is-resting-focal' : ''}`
                      )}
                      onClick={(e) => {
                        handleNodeFallbackClick(node.person, e);
                      }}
                    >
                      {placement.hasLeader && (
                        <line
                          x1={node.x}
                          y1={node.y}
                          x2={placement.x}
                          y2={placement.y}
                          className={cx(loomStyles, 'kinship-loom-label-leader')}
                        />
                      )}
                      <rect
                        x={placement.boxX - (isRestingFocal ? 3 : 0)}
                        y={placement.boxY - (isRestingFocal ? 2 : 0)}
                        width={placement.width + (isRestingFocal ? 6 : 0)}
                        height={placement.height + (isRestingFocal ? 4 : 0)}
                        rx={isRestingFocal ? 8 : 5}
                        className={cx(
                          loomStyles,
                          `kinship-loom-label-bg${isRestingFocal ? ' is-focal-pill' : ''}`
                        )}
                      />
                      <text
                        x={placement.x}
                        y={placement.y + 4}
                        textAnchor={placement.textAnchor}
                        data-label-y={placement.y}
                        className={cx(loomStyles, 'kinship-loom-node-label')}
                      >
                        {node.person.full_name}
                      </text>
                    </g>
                  );
                })}
            </g>
          </svg>
        </div>

        <div
          className={cx(loomStyles, 'kinship-loom-zoom-controls')}
          role="group"
          aria-label="Kinship Loom zoom controls"
        >
          <button
            type="button"
            className={zoomBtnClass}
            aria-label="Zoom in Kinship Loom"
            title="Zoom in"
            onClick={handleZoomIn}
          >
            +
          </button>
          <button
            type="button"
            className={zoomBtnClass}
            aria-label="Zoom out Kinship Loom"
            title="Zoom out"
            onClick={handleZoomOut}
          >
            −
          </button>
          <button
            type="button"
            className={joinClasses(
              cx(controlStyles, `pill-btn${isFitMode ? ' active' : ''}`),
              cx(loomStyles, 'kinship-loom-zoom-btn')
            )}
            aria-pressed={isFitMode}
            title={isFitMode ? 'Return to 1:1 readable scale' : 'Fit full river to viewport'}
            onClick={handleToggleFit}
          >
            Fit
          </button>
        </div>
      </div>
    </section>
  );
};
