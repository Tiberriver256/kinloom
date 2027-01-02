import type React from 'react';
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import type { ArchivalDiagramLayout, LineageSpotlight } from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import type { TreeKinshipPathHighlight } from '../../lib/tree/treeKinshipPath.js';
import controlStyles from '../../styles/Controls.module.css';
import treePageStyles from '../TreePage.module.css';
import type { ViewportSnapshot } from './useTreeViewportTransform.js';

export interface MinimapViewportRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function computeMinimapViewportRect(
  snapshot: ViewportSnapshot,
  bounds: ArchivalDiagramLayout['bounds']
): MinimapViewportRect {
  const graphW = Math.max(1, bounds.maxX - bounds.minX);
  const graphH = Math.max(1, bounds.maxY - bounds.minY);
  const safeZoom = Math.max(0.02, snapshot.zoom);
  const rawViewX = -snapshot.pan.x / safeZoom;
  const rawViewY = -snapshot.pan.y / safeZoom;
  const rawViewW = snapshot.viewportWidth / safeZoom;
  const rawViewH = snapshot.viewportHeight / safeZoom;

  const clampedX1 = Math.max(bounds.minX, Math.min(bounds.maxX, rawViewX));
  const clampedY1 = Math.max(bounds.minY, Math.min(bounds.maxY, rawViewY));
  const clampedX2 = Math.max(clampedX1, Math.min(bounds.maxX, rawViewX + rawViewW));
  const clampedY2 = Math.max(clampedY1, Math.min(bounds.maxY, rawViewY + rawViewH));
  const minRectW = Math.max(24, graphW * 0.04);
  const minRectH = Math.max(20, graphH * 0.04);
  const width = Math.max(minRectW, clampedX2 - clampedX1);
  const height = Math.max(minRectH, clampedY2 - clampedY1);
  const x = Math.min(clampedX1, Math.max(bounds.minX, bounds.maxX - width));
  const y = Math.min(clampedY1, Math.max(bounds.minY, bounds.maxY - height));

  return { x, y, width, height };
}

function applyViewportRectAttributes(rectEl: SVGRectElement, rect: MinimapViewportRect): void {
  rectEl.setAttribute('x', String(rect.x));
  rectEl.setAttribute('y', String(rect.y));
  rectEl.setAttribute('width', String(rect.width));
  rectEl.setAttribute('height', String(rect.height));
}

function useMinimapViewportSync(
  viewportRectRef: React.RefObject<SVGRectElement | null>,
  bounds: ArchivalDiagramLayout['bounds'],
  expanded: boolean,
  getViewportSnapshot: () => ViewportSnapshot,
  subscribeTransform: (listener: (snapshot: ViewportSnapshot) => void) => () => void
): void {
  useEffect(() => {
    if (!expanded) {
      return undefined;
    }
    const syncViewportRect = (nextSnapshot: ViewportSnapshot): void => {
      const rectEl = viewportRectRef.current;
      if (!rectEl) {
        return;
      }
      applyViewportRectAttributes(rectEl, computeMinimapViewportRect(nextSnapshot, bounds));
    };
    syncViewportRect(getViewportSnapshot());
    return subscribeTransform(syncViewportRect);
  }, [bounds, expanded, getViewportSnapshot, subscribeTransform, viewportRectRef]);
}

export interface TreeMinimapProps {
  readonly minimapRef?: React.RefObject<HTMLElement | null>;
  readonly layout: ArchivalDiagramLayout;
  readonly spotlight: LineageSpotlight | null;
  readonly kinshipPath?: TreeKinshipPathHighlight | null | undefined;
  readonly selectedPersonId: string | null;
  readonly anchorPersonId?: string | null;
  readonly getViewportSnapshot: () => ViewportSnapshot;
  readonly subscribeTransform: (listener: (snapshot: ViewportSnapshot) => void) => () => void;
  readonly onNavigateToPoint: (graphX: number, graphY: number) => void;
  readonly onPanBy: (dx: number, dy: number) => void;
  readonly onFit: () => void;
}

export const TreeMinimap = memo(function TreeMinimap({
  minimapRef,
  layout,
  spotlight,
  kinshipPath = null,
  selectedPersonId,
  anchorPersonId = null,
  getViewportSnapshot,
  subscribeTransform,
  onNavigateToPoint,
  onPanBy,
  onFit,
}: TreeMinimapProps) {
  const [expanded, setExpanded] = useState<boolean>(false);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const viewportRectRef = useRef<SVGRectElement | null>(null);
  const draggingPointerIdRef = useRef<number | null>(null);
  const dragRectRef = useRef<DOMRect | null>(null);
  const pendingDragPointRef = useRef<{ readonly clientX: number; readonly clientY: number } | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const panelId = useId();

  const { bounds } = layout;
  const graphW = Math.max(1, bounds.maxX - bounds.minX);
  const graphH = Math.max(1, bounds.maxY - bounds.minY);
  const svgHeight = Math.max(68, Math.min(132, Math.round((180 * graphH) / graphW)));

  useMinimapViewportSync(viewportRectRef, bounds, expanded, getViewportSnapshot, subscribeTransform);

  const navigateFromClientPoint = useCallback(
    (clientX: number, clientY: number, cachedRect?: DOMRect | null): void => {
      const svg = svgRef.current;
      if (!svg) {
        return;
      }
      const rect = cachedRect ?? svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return;
      }
      const normX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const normY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      onNavigateToPoint(bounds.minX + normX * graphW, bounds.minY + normY * graphH);
    },
    [bounds.minX, bounds.minY, graphH, graphW, onNavigateToPoint]
  );

  const cancelScheduledDrag = useCallback((): void => {
    if (dragRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    pendingDragPointRef.current = null;
  }, []);

  const scheduleDragNavigate = useCallback(
    (clientX: number, clientY: number): void => {
      pendingDragPointRef.current = { clientX, clientY };
      if (dragRafRef.current !== null) {
        return;
      }
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        const pt = pendingDragPointRef.current;
        pendingDragPointRef.current = null;
        if (pt) {
          navigateFromClientPoint(pt.clientX, pt.clientY, dragRectRef.current);
        }
        return;
      }
      dragRafRef.current = window.requestAnimationFrame(() => {
        dragRafRef.current = null;
        const pt = pendingDragPointRef.current;
        pendingDragPointRef.current = null;
        if (pt) {
          navigateFromClientPoint(pt.clientX, pt.clientY, dragRectRef.current);
        }
      });
    },
    [navigateFromClientPoint]
  );

  useEffect(() => cancelScheduledDrag, [cancelScheduledDrag]);

  const staticSvgLayer = useMemo(() => {
    if (!expanded) {
      return null;
    }
    const highlightedIds = kinshipPath ? kinshipPath.personIds : (spotlight?.highlightedPersonIds ?? null);
    return (
      <>
        {layout.genBands.map((band) => (
          <line
            key={band.gen}
            x1={layout.bounds.minX + 16}
            y1={band.y + 26}
            x2={layout.bounds.maxX - 16}
            y2={band.y + 26}
            stroke="var(--border-decorative)"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
            opacity="0.6"
          />
        ))}
        {layout.nodes.map((node) => {
          const isSelected = selectedPersonId === node.person.id;
          const isLit = Boolean(highlightedIds?.has(node.person.id));
          const isAnchor = anchorPersonId === node.person.id;
          const fill =
            isSelected || isLit || isAnchor
              ? 'var(--accent-primary)'
              : node.isDirect
                ? 'var(--surface-header)'
                : 'var(--border-control)';
          return (
            <rect
              key={node.person.id}
              data-anchor={isAnchor ? 'true' : undefined}
              x={node.x}
              y={node.y}
              width={node.width}
              height={node.height}
              rx={4}
              fill={fill}
              opacity={highlightedIds && !isLit && !isAnchor ? 0.3 : 0.9}
            />
          );
        })}
      </>
    );
  }, [anchorPersonId, expanded, kinshipPath, layout, selectedPersonId, spotlight]);

  const initialViewportRect = expanded ? computeMinimapViewportRect(getViewportSnapshot(), bounds) : null;

  return (
    <aside
      ref={minimapRef}
      className={cx(treePageStyles, `tree-minimap${expanded ? ' is-expanded' : ' is-collapsed'}`)}
      aria-label="Tree overview minimap"
    >
      <div className={cx(treePageStyles, 'tree-minimap-header')}>
        <span className={cx(treePageStyles, 'tree-minimap-title')}>Overview</span>
        <button
          type="button"
          className={cx(controlStyles, 'pill-btn tree-minimap-toggle')}
          aria-expanded={expanded}
          aria-controls={panelId}
          aria-label={
            expanded
              ? buildAccessibleName('Hide', 'overview minimap', { separator: ' ' })
              : buildAccessibleName('Overview', 'expand overview minimap')
          }
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((prev) => !prev);
          }}
        >
          {expanded ? 'Hide' : 'Overview'}
        </button>
      </div>

      {expanded && initialViewportRect && (
        <button
          type="button"
          id={panelId}
          className={cx(treePageStyles, 'tree-minimap-surface')}
          aria-label="Interactive tree minimap. Select or drag to pan, or use arrow keys to move viewport and Home to fit."
          onKeyDown={(e) => {
            const snapshot = getViewportSnapshot();
            const stepX = Math.max(80, Math.round(snapshot.viewportWidth * 0.16));
            const stepY = Math.max(60, Math.round(snapshot.viewportHeight * 0.16));
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              e.stopPropagation();
              onPanBy(stepX, 0);
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              e.stopPropagation();
              onPanBy(-stepX, 0);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              e.stopPropagation();
              onPanBy(0, stepY);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              e.stopPropagation();
              onPanBy(0, -stepY);
            } else if (e.key === 'Home' || e.key === '0') {
              e.preventDefault();
              e.stopPropagation();
              onFit();
            }
          }}
          onPointerDown={(e) => {
            e.stopPropagation();
            draggingPointerIdRef.current = e.pointerId;
            dragRectRef.current = svgRef.current?.getBoundingClientRect() ?? null;
            if (typeof e.currentTarget.setPointerCapture === 'function') {
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Ignore synthetic events without an active pointer capture target.
              }
            }
            navigateFromClientPoint(e.clientX, e.clientY, dragRectRef.current);
          }}
          onPointerMove={(e) => {
            if (draggingPointerIdRef.current !== e.pointerId) {
              return;
            }
            e.stopPropagation();
            scheduleDragNavigate(e.clientX, e.clientY);
          }}
          onPointerUp={(e) => {
            if (draggingPointerIdRef.current === e.pointerId) {
              e.stopPropagation();
              const pending = pendingDragPointRef.current;
              cancelScheduledDrag();
              if (pending) {
                navigateFromClientPoint(pending.clientX, pending.clientY, dragRectRef.current);
              }
              draggingPointerIdRef.current = null;
              dragRectRef.current = null;
            }
          }}
          onPointerCancel={(e) => {
            if (draggingPointerIdRef.current === e.pointerId) {
              cancelScheduledDrag();
              draggingPointerIdRef.current = null;
              dragRectRef.current = null;
            }
          }}
          onClick={(e) => {
            e.stopPropagation();
          }}
        >
          <svg
            ref={svgRef}
            className={cx(treePageStyles, 'tree-minimap-svg')}
            width="100%"
            height={svgHeight}
            viewBox={`${bounds.minX} ${bounds.minY} ${graphW} ${graphH}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {staticSvgLayer}
            <rect
              ref={viewportRectRef}
              className={cx(treePageStyles, 'tree-minimap-viewport')}
              x={initialViewportRect.x}
              y={initialViewportRect.y}
              width={initialViewportRect.width}
              height={initialViewportRect.height}
              fill="var(--tree-minimap-viewport-fill, rgba(122, 70, 18, 0.12))"
              stroke="var(--accent-primary)"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        </button>
      )}
    </aside>
  );
});
