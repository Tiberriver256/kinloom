import type { Person } from '@kinloom/core';
import React, { useMemo } from 'react';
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
import {
  getSharedCardClipId,
  prepareDiagramNodes,
  type TreeViewportSnapshot,
  useCulledDiagramLayers,
  useFocusedCanvasTarget,
  useQuantizedCullRect,
} from './useTreeCanvasCulling.js';

export type { TreeViewportSnapshot } from './useTreeCanvasCulling.js';

const SHARED_AVATAR_CLIP_ID = 'tree-avatar-clip-shared';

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

        <g className={'tree-layer-nodes'}>
          {visibleNodes.map((prepared) => {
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
