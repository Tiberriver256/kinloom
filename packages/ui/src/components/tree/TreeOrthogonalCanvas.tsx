import type { Person } from '@kinloom/core';
import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import type {
  ArchivalDiagramLayout,
  LineageSpotlight,
  SemanticZoomLevel,
} from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import type { TreeColorLegendItem, TreeResearchClueBadge } from '../../lib/tree/treeColorOverlays.js';
import type { TreeKinshipPathHighlight } from '../../lib/tree/treeKinshipPath.js';
import { formatTreeLabelWithSuffix, KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import treeCanvasStyles from './TreeCanvas.module.css';
import { CanvasEarlyLossStrip, CanvasUnionHub, getSharedEarlyChipClipId } from './TreeCanvasOverlaysLayer.js';
import { GenBandsLayer, HangingRailItem, OrthogonalBusItem } from './TreeEdgesLayer.js';
import { type DiagramFocusRect, DiagramNodeCard, SiblingToggleItem } from './TreeNodesLayer.js';
import { hitTestSpatialGrid, type LayoutSpatialIndex } from './treeViewportCulling.js';
import {
  getSharedCardClipId,
  type PreparedDiagramNode,
  prepareDiagramNodes,
  type TreeViewportSnapshot,
  useCulledDiagramLayers,
  useFocusedCanvasTarget,
  useQuantizedCullRect,
} from './useTreeCanvasCulling.js';

export type { TreeViewportSnapshot } from './useTreeCanvasCulling.js';

const SHARED_AVATAR_CLIP_ID = 'tree-avatar-clip-shared';
const OVERVIEW_CANVAS_NODE_THRESHOLD = 160;
const OVERVIEW_MAX_CANVAS_PX = 4096;

interface TreeOverviewCanvasLayerProps {
  readonly layout: ArchivalDiagramLayout;
  readonly spatialIndex: LayoutSpatialIndex;
  readonly visibleBuses: ArchivalDiagramLayout['buses'];
  readonly visibleHubs: ArchivalDiagramLayout['hubs'];
  readonly visibleNodes: readonly PreparedDiagramNode[];
  readonly selectedPersonId: string | null;
  readonly highlightedIds: ReadonlySet<string> | null;
  readonly dimmedPersonIds: ReadonlySet<string> | null;
  readonly onSelectPerson: (person: Person, fromKeyboard: boolean) => void;
}

const TreeOverviewCanvasLayer: React.FC<TreeOverviewCanvasLayerProps> = React.memo(
  ({
    layout,
    spatialIndex,
    visibleBuses,
    visibleHubs,
    visibleNodes,
    selectedPersonId,
    highlightedIds,
    dimmedPersonIds,
    onSelectPerson,
  }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const width = Math.max(1, layout.bounds.maxX - layout.bounds.minX);
    const height = Math.max(1, layout.bounds.maxY - layout.bounds.minY);
    const scale = Math.min(1, OVERVIEW_MAX_CANVAS_PX / Math.max(width, height));
    const pixelWidth = Math.max(1, Math.round(width * scale));
    const pixelHeight = Math.max(1, Math.round(height * scale));

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) {
        return;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return;
      }
      ctx.save();
      ctx.clearRect(0, 0, pixelWidth, pixelHeight);
      ctx.scale(scale, scale);
      ctx.translate(-layout.bounds.minX, -layout.bounds.minY);

      const cs = typeof window !== 'undefined' ? window.getComputedStyle(document.documentElement) : null;
      const lineStroke = cs?.getPropertyValue('--border-strong').trim() || '#8a7f70';
      const cardFill = cs?.getPropertyValue('--surface-card').trim() || '#fbf8f1';
      const cardStroke = cs?.getPropertyValue('--border-control').trim() || '#b7ab99';
      const accentColor = cs?.getPropertyValue('--action-primary').trim() || '#7b3e26';

      ctx.strokeStyle = lineStroke;
      ctx.lineWidth = Math.max(1.5, 1 / scale);
      ctx.beginPath();
      for (const bus of visibleBuses) {
        if (bus.stemPoints.length >= 2) {
          const first = bus.stemPoints[0];
          if (first) {
            ctx.moveTo(first.x, first.y);
            for (let i = 1; i < bus.stemPoints.length; i += 1) {
              const pt = bus.stemPoints[i];
              if (pt) {
                ctx.lineTo(pt.x, pt.y);
              }
            }
          }
        }
        ctx.moveTo(bus.railMinX, bus.busY);
        ctx.lineTo(bus.railMaxX, bus.busY);
        for (const drop of bus.childDrops) {
          ctx.moveTo(drop.x, bus.busY);
          ctx.lineTo(drop.x, drop.toY);
        }
      }
      ctx.stroke();

      ctx.fillStyle = lineStroke;
      for (const hub of visibleHubs) {
        ctx.beginPath();
        ctx.arc(hub.x, hub.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }

      const hasSelection = highlightedIds !== null;
      for (const prepared of visibleNodes) {
        const { node } = prepared;
        const pid = node.person.id;
        const isLit = Boolean(highlightedIds?.has(pid));
        const isSelected = selectedPersonId === pid;
        const isDimmed = Boolean((hasSelection && !isLit) || dimmedPersonIds?.has(pid));
        ctx.globalAlpha = isDimmed ? 0.3 : 1;
        ctx.fillStyle = cardFill;
        ctx.fillRect(node.x, node.y, node.width, node.height);
        ctx.strokeStyle = isSelected || isLit ? accentColor : cardStroke;
        ctx.lineWidth = isSelected ? Math.max(3, 2 / scale) : Math.max(1.5, 1 / scale);
        ctx.strokeRect(node.x, node.y, node.width, node.height);
      }
      ctx.restore();
    }, [
      layout.bounds.minX,
      layout.bounds.minY,
      pixelWidth,
      pixelHeight,
      scale,
      visibleBuses,
      visibleHubs,
      visibleNodes,
      selectedPersonId,
      highlightedIds,
      dimmedPersonIds,
    ]);

    const pointerDownRef = useRef<{ readonly x: number; readonly y: number } | null>(null);

    const handleCanvasPointerDown = useCallback((event: React.PointerEvent<HTMLCanvasElement>): void => {
      pointerDownRef.current = { x: event.clientX, y: event.clientY };
    }, []);

    const handleCanvasPointerUp = useCallback(
      (event: React.PointerEvent<HTMLCanvasElement>): void => {
        const start = pointerDownRef.current;
        pointerDownRef.current = null;
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) {
          return;
        }
        const canvas = canvasRef.current;
        if (!canvas) {
          return;
        }
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return;
        }
        const graphX = layout.bounds.minX + ((event.clientX - rect.left) / rect.width) * width;
        const graphY = layout.bounds.minY + ((event.clientY - rect.top) / rect.height) * height;
        const hitIdx = hitTestSpatialGrid(spatialIndex.nodeGrid, graphX, graphY);
        if (hitIdx >= 0) {
          const hitNode = layout.nodes[hitIdx];
          if (hitNode) {
            onSelectPerson(hitNode.person, false);
          }
        }
      },
      [
        layout.bounds.minX,
        layout.bounds.minY,
        layout.nodes,
        spatialIndex.nodeGrid,
        width,
        height,
        onSelectPerson,
      ]
    );

    return (
      <foreignObject x={layout.bounds.minX} y={layout.bounds.minY} width={width} height={height}>
        <canvas
          ref={canvasRef}
          width={pixelWidth}
          height={pixelHeight}
          data-tree-overview-canvas="true"
          style={{ width: `${width}px`, height: `${height}px`, display: 'block', cursor: 'pointer' }}
          onPointerDown={handleCanvasPointerDown}
          onPointerUp={handleCanvasPointerUp}
        />
      </foreignObject>
    );
  }
);

export interface TreeOrthogonalCanvasProps {
  readonly layout: ArchivalDiagramLayout;
  readonly spotlight: LineageSpotlight | null;
  readonly kinshipPath?: TreeKinshipPathHighlight | null | undefined;
  readonly selectedPersonId: string | null;
  readonly anchorPersonId?: string | null;
  readonly colorByPersonId?: ReadonlyMap<string, TreeColorLegendItem> | null | undefined;
  readonly dimmedPersonIds?: ReadonlySet<string> | null | undefined;
  readonly researchClueByPersonId?: ReadonlyMap<string, TreeResearchClueBadge> | null | undefined;
  readonly semanticZoom: SemanticZoomLevel;
  readonly activeBranchLabel: string;
  readonly personThumbMap: ReadonlyMap<string, string>;
  readonly baseUrl: string;
  readonly onSelectPerson: (person: Person, fromKeyboard: boolean) => void;
  readonly onToggleUnionSiblings: (unionId: string) => void;
  readonly onFocusRect?: ((rect: DiagramFocusRect) => void) | undefined;
  readonly getViewportSnapshot?: () => TreeViewportSnapshot;
  readonly subscribeTransform?: (listener: (snapshot: TreeViewportSnapshot) => void) => () => void;
}

export const TreeOrthogonalCanvas: React.FC<TreeOrthogonalCanvasProps> = React.memo(
  ({
    layout,
    spotlight,
    kinshipPath = null,
    selectedPersonId,
    anchorPersonId = null,
    colorByPersonId = null,
    dimmedPersonIds = null,
    researchClueByPersonId = null,
    semanticZoom,
    activeBranchLabel,
    personThumbMap,
    baseUrl,
    onSelectPerson,
    onToggleUnionSiblings,
    onFocusRect,
    getViewportSnapshot,
    subscribeTransform,
  }) => {
    const highlightedIds = kinshipPath ? kinshipPath.personIds : (spotlight?.highlightedPersonIds ?? null);
    const highlightedBusUnionIds = kinshipPath
      ? kinshipPath.busUnionIds
      : (spotlight?.highlightedUnionIds ?? null);
    const highlightedHubUnionIds = kinshipPath
      ? kinshipPath.hubUnionIds
      : (spotlight?.highlightedUnionIds ?? null);
    const hasSelection = highlightedIds !== null;
    const cullRect = useQuantizedCullRect(getViewportSnapshot, subscribeTransform);
    const { focusedTarget, handleSvgFocusCapture, handleSvgBlurCapture } = useFocusedCanvasTarget(
      cullRect !== null
    );

    const cardClipSpecs = useMemo(() => {
      const seen = new Map<
        string,
        { readonly id: string; readonly width: number; readonly height: number }
      >();
      for (const node of layout.nodes) {
        const id = getSharedCardClipId(node.width, node.height);
        if (!seen.has(id)) {
          seen.set(id, { id, width: node.width, height: node.height });
        }
      }
      return [...seen.values()];
    }, [layout.nodes]);

    const earlyChipClipSpecs = useMemo(() => {
      const seen = new Map<
        string,
        { readonly id: string; readonly width: number; readonly height: number }
      >();
      for (const strip of layout.earlyLossStrips) {
        for (const chip of strip.chips) {
          const id = getSharedEarlyChipClipId(chip.width, chip.height);
          if (!seen.has(id)) {
            seen.set(id, { id, width: chip.width, height: chip.height });
          }
        }
      }
      return [...seen.values()];
    }, [layout.earlyLossStrips]);

    const preparedNodes = useMemo(
      () => prepareDiagramNodes(layout.nodes, personThumbMap, baseUrl),
      [layout.nodes, personThumbMap, baseUrl]
    );

    const {
      spatialIndex,
      visibleBuses,
      visibleHangingRails,
      visibleEarlyLossStrips,
      visibleSiblingToggles,
      visibleHubs,
      visibleNodes,
    } = useCulledDiagramLayers({
      layout,
      preparedNodes,
      cullRect,
      selectedPersonId,
      anchorPersonId,
      kinshipPathPersonIds: kinshipPath?.personIds ?? null,
      focusedTarget,
    });

    const useOverviewCanvas =
      semanticZoom === 'overview' && visibleNodes.length > OVERVIEW_CANVAS_NODE_THRESHOLD;
    const focusedPersonId = focusedTarget?.kind === 'person' ? focusedTarget.id : null;
    const svgNodes = useMemo(() => {
      if (!useOverviewCanvas) {
        return visibleNodes;
      }
      const pinned = visibleNodes.filter((prepared) => {
        const pid = prepared.node.person.id;
        return pid === selectedPersonId || pid === anchorPersonId || pid === focusedPersonId;
      });
      if (pinned.length > 0) {
        return pinned;
      }
      return visibleNodes[0] ? [visibleNodes[0]] : [];
    }, [useOverviewCanvas, visibleNodes, selectedPersonId, anchorPersonId, focusedPersonId]);

    return (
      <svg
        className={cx(
          treeCanvasStyles,
          `tree-canvas tree-canvas-${semanticZoom}${hasSelection ? ' has-selection' : ''}`
        )}
        width={layout.bounds.maxX}
        height={layout.bounds.maxY}
        viewBox={`${layout.bounds.minX} ${layout.bounds.minY} ${layout.bounds.maxX - layout.bounds.minX} ${layout.bounds.maxY - layout.bounds.minY}`}
        role="group"
        aria-label={formatTreeLabelWithSuffix(activeBranchLabel, KINLOOM_VOCABULARY.tree.chartCanvasSuffix)}
        onFocusCapture={handleSvgFocusCapture}
        onBlurCapture={handleSvgBlurCapture}
      >
        <defs>
          {cardClipSpecs.map((spec) => (
            <clipPath key={spec.id} id={spec.id}>
              <rect
                x={2}
                y={2}
                width={Math.max(0, spec.width - 4)}
                height={Math.max(0, spec.height - 4)}
                rx={2}
              />
            </clipPath>
          ))}
          {earlyChipClipSpecs.map((spec) => (
            <clipPath key={spec.id} id={spec.id}>
              <rect
                x={2}
                y={2}
                width={Math.max(0, spec.width - 4)}
                height={Math.max(0, spec.height - 4)}
                rx={2}
              />
            </clipPath>
          ))}
          <clipPath id={SHARED_AVATAR_CLIP_ID}>
            <circle cx={24} cy={26} r={13} />
          </clipPath>
        </defs>

        <GenBandsLayer genBands={layout.genBands} maxX={layout.bounds.maxX} />

        {useOverviewCanvas ? (
          <TreeOverviewCanvasLayer
            layout={layout}
            spatialIndex={spatialIndex}
            visibleBuses={visibleBuses}
            visibleHubs={visibleHubs}
            visibleNodes={visibleNodes}
            selectedPersonId={selectedPersonId}
            highlightedIds={highlightedIds}
            dimmedPersonIds={dimmedPersonIds}
            onSelectPerson={onSelectPerson}
          />
        ) : (
          <>
            <g className={'tree-layer-buses'}>
              {visibleBuses.map((bus) => (
                <OrthogonalBusItem
                  key={bus.unionId}
                  bus={bus}
                  highlightedIds={highlightedIds}
                  isUnionLit={Boolean(highlightedBusUnionIds?.has(bus.unionId))}
                />
              ))}
            </g>

            <g className={'tree-layer-hanging-rails'}>
              {visibleHangingRails.map((rail) => (
                <HangingRailItem key={`rail-${rail.unionId}`} rail={rail} highlightedIds={highlightedIds} />
              ))}
            </g>

            <g className={'tree-layer-early-strips'}>
              {visibleEarlyLossStrips.map((strip) => (
                <CanvasEarlyLossStrip
                  key={`early-${strip.unionId}`}
                  strip={strip}
                  selectedPersonId={selectedPersonId}
                  highlightedIds={highlightedIds}
                  onSelect={onSelectPerson}
                  onFocusRect={onFocusRect}
                />
              ))}
            </g>

            <g className={'tree-layer-sibling-toggles'}>
              {visibleSiblingToggles.map((toggle) => (
                <SiblingToggleItem
                  key={`toggle-${toggle.unionId}`}
                  toggle={toggle}
                  isLit={Boolean(highlightedBusUnionIds?.has(toggle.unionId))}
                  onToggle={onToggleUnionSiblings}
                  onFocusRect={onFocusRect}
                />
              ))}
            </g>

            <g className={'tree-layer-hubs'}>
              {visibleHubs.map((hub) => (
                <CanvasUnionHub
                  key={`hub-${hub.union.id}`}
                  hub={hub}
                  isLit={Boolean(
                    highlightedHubUnionIds?.has(hub.union.id) ||
                      (!kinshipPath &&
                        highlightedIds &&
                        hub.union.partnerIds.some((pid) => highlightedIds.has(pid)))
                  )}
                />
              ))}
            </g>
          </>
        )}

        <g className={'tree-layer-nodes'}>
          {svgNodes.map((prepared) => {
            const pid = prepared.node.person.id;
            return (
              <DiagramNodeCard
                key={pid}
                node={prepared.node}
                displayName={prepared.displayName}
                compactName={prepared.compactName}
                surnameOrGiven={prepared.surnameOrGiven}
                lifespan={prepared.lifespan}
                thumbUrl={prepared.thumbUrl}
                initials={prepared.initials}
                isSelected={selectedPersonId === pid}
                isLit={Boolean(highlightedIds?.has(pid))}
                isAnchor={anchorPersonId === pid}
                isOnKinshipPath={Boolean(kinshipPath?.personIds.has(pid))}
                colorOverlayItem={colorByPersonId?.get(pid) ?? null}
                isLegendDimmed={Boolean(dimmedPersonIds?.has(pid))}
                researchClueBadge={researchClueByPersonId?.get(pid) ?? null}
                semanticZoom={semanticZoom}
                sharedCardClipId={prepared.cardClipId}
                sharedAvatarClipId={SHARED_AVATAR_CLIP_ID}
                onSelect={onSelectPerson}
                onFocusRect={onFocusRect}
              />
            );
          })}
        </g>
      </svg>
    );
  }
);
