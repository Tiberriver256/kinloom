import type { KinshipEdge, Person } from '@kinloom/core';
import type React from 'react';
import { Suspense, useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { EmptyStateNotice } from '../../components/Atoms.js';
import type { CanvasPanDirection } from '../../components/CanvasPanControls.js';
import { lazyImport } from '../../components/lazyImport.js';
import { TreeColorLegend } from '../../components/tree/TreeColorLegend.js';
import { TreeOrthogonalCanvas } from '../../components/tree/TreeOrthogonalCanvas.js';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import {
  type ArchivalDiagramLayout,
  type ArchivalTreeModel,
  EMPTY_DIAGRAM_LAYOUT,
  type LineageSpotlight,
  type TreeLineageMode,
  type TreeViewSurface,
} from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import type { FanChartModel, FanLayoutMode } from '../../lib/tree/fanChartLayout.js';
import type {
  TreeColorOverlayResult,
  TreeResearchCluesOverlayResult,
} from '../../lib/tree/treeColorOverlays.js';
import type { TreeKinshipPathHighlight } from '../../lib/tree/treeKinshipPath.js';
import type { TreeColorMode } from '../../lib/tree/types.js';
import controlStyles from '../../styles/Controls.module.css';
import treePageStyles from '../TreePage.module.css';
import { TreeMinimap } from './TreeMinimap.js';
import { TreeZoomControls } from './TreeZoomControls.js';
import { useTreeCanvasInteractions } from './useTreeCanvasInteractions.js';
import { useTreeViewportTransform } from './useTreeViewportTransform.js';

const LazyTreeFanChart = lazyImport(async () => {
  const module = await import('../../components/tree/TreeFanChart.js');
  return { default: module.TreeFanChart };
});

const getServerFanZoom = (): number => 1;

interface TreeEmptyStateProps {
  readonly totalArchivePeople: number;
  readonly canEdit: boolean;
  readonly onboarding: OnboardingContextValue | null;
  readonly hasResettableFilter: boolean;
  readonly onAddPerson: () => void;
  readonly onShowFullTree: () => void;
}

const TreeEmptyState: React.FC<TreeEmptyStateProps> = ({
  totalArchivePeople,
  canEdit,
  onboarding,
  hasResettableFilter,
  onAddPerson,
  onShowFullTree,
}) => (
  <div className={cx(treePageStyles, 'tree-empty-wrap')}>
    {totalArchivePeople === 0 ? (
      <EmptyStateNotice
        eyebrow="Family Tree"
        title="Your family tree is ready for its first branch"
        body="This archive has no people yet. Add connected relatives to build the interactive family tree and fan chart."
        action={
          canEdit ? (
            <button type="button" className={cx(controlStyles, 'pill-btn active')} onClick={onAddPerson}>
              + Add first person
            </button>
          ) : undefined
        }
        secondaryAction={
          onboarding ? (
            <button
              type="button"
              className={cx(controlStyles, 'pill-btn')}
              onClick={() => {
                onboarding.openGuide('core-tree-pedigree');
              }}
            >
              Watch Tree tutorial
            </button>
          ) : undefined
        }
      />
    ) : (
      <EmptyStateNotice
        title="No people appear in this branch view."
        body="Switch to All Branches to view the documented family lines."
        action={
          hasResettableFilter ? (
            <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onShowFullTree}>
              Show All Branches
            </button>
          ) : undefined
        }
      />
    )}
  </div>
);

interface FanPanZoomSurfaceProps {
  readonly allPeople: readonly Person[];
  readonly allKinship: readonly KinshipEdge[];
  readonly fanFocalPersonId: string | null;
  readonly fanModel: FanChartModel;
  readonly fanLayoutMode: FanLayoutMode;
  readonly fanMaxGenerations: number;
  readonly onFanMaxGenerationsChange: (depth: number) => void;
  readonly selectedPersonId: string | null;
  readonly kinshipPathIds: ReadonlySet<string> | null;
  readonly activeBranchLabel: string;
  readonly colorMode: TreeColorMode;
  readonly colorOverlay: TreeColorOverlayResult;
  readonly showResearchClues: boolean;
  readonly researchCluesOverlay: TreeResearchCluesOverlayResult;
  readonly activeLegendKey: string | null;
  readonly onToggleLegendFilterKey: (key: string) => void;
  readonly onClearLegendFilter: () => void;
  readonly dimmedPersonIds: ReadonlySet<string> | null;
  readonly modalOpen: boolean;
  readonly onSelectPerson: (person: Person, fromKeyboard?: boolean) => void;
  readonly onChangeFanFocalPerson: (person: Person) => void;
}

const FanPanZoomSurface: React.FC<FanPanZoomSurfaceProps> = ({
  allPeople,
  allKinship,
  fanFocalPersonId,
  fanModel,
  fanLayoutMode,
  fanMaxGenerations,
  onFanMaxGenerationsChange,
  selectedPersonId,
  kinshipPathIds,
  activeBranchLabel,
  colorMode,
  colorOverlay,
  showResearchClues,
  researchCluesOverlay,
  activeLegendKey,
  onToggleLegendFilterKey,
  onClearLegendFilter,
  dimmedPersonIds,
  modalOpen,
  onSelectPerson,
  onChangeFanFocalPerson,
}) => {
  const fanViewportRef = useRef<HTMLDivElement | null>(null);
  const fanStageRef = useRef<HTMLDivElement | null>(null);
  const fanControlsRef = useRef<HTMLDivElement | null>(null);

  const fanLayoutBounds = useMemo<ArchivalDiagramLayout>(
    () => ({
      ...EMPTY_DIAGRAM_LAYOUT,
      bounds: {
        minX: 0,
        maxX: fanModel.viewBox.width,
        minY: 0,
        maxY: fanModel.viewBox.height,
      },
    }),
    [fanModel.viewBox.width, fanModel.viewBox.height]
  );

  const fanViewport = useTreeViewportTransform({
    diagramLayout: fanLayoutBounds,
    containerRef: fanViewportRef,
    stageRef: fanStageRef,
    controlsRef: fanControlsRef,
  });

  const fanInteractions = useTreeCanvasInteractions({
    isReady: true,
    surface: 'fan',
    enabled: true,
    createPersonOpen: modalOpen,
    containerRef: fanViewportRef,
    viewport: fanViewport,
  });

  const fanFitKey = `${fanModel.focalPerson?.id ?? 'none'}|${fanModel.maxGenerations}|${fanModel.layoutMode}`;
  const lastFanFitKeyRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (lastFanFitKeyRef.current !== fanFitKey) {
      lastFanFitKeyRef.current = fanFitKey;
      fanViewport.fitToViewport();
    }
  }, [fanFitKey, fanViewport]);

  const getQuantizedFanZoom = useCallback((): number => {
    const raw = fanViewport.getViewportSnapshot().zoom;
    return Math.round(raw * 20) / 20;
  }, [fanViewport]);

  const currentZoom = useSyncExternalStore(
    fanViewport.subscribeTransform,
    getQuantizedFanZoom,
    getServerFanZoom
  );

  const { animateToTransform, animationTargetRef, transformRef, handleDiagramZoomBy } = fanViewport;

  const handleFanPan = useCallback(
    (direction: CanvasPanDirection) => {
      const step = 120;
      const base = animationTargetRef.current ?? transformRef.current;
      const dx = direction === 'left' ? step : direction === 'right' ? -step : 0;
      const dy = direction === 'up' ? step : direction === 'down' ? -step : 0;
      animateToTransform({ zoom: base.zoom, pan: { x: base.pan.x + dx, y: base.pan.y + dy } }, 140);
    },
    [animateToTransform, animationTargetRef, transformRef]
  );

  const handleFanZoomIn = useCallback(() => {
    handleDiagramZoomBy(1.28);
  }, [handleDiagramZoomBy]);

  const handleFanZoomOut = useCallback(() => {
    handleDiagramZoomBy(1 / 1.28);
  }, [handleDiagramZoomBy]);

  const fanStageStyle = useMemo<React.CSSProperties>(
    () => ({
      width: fanModel.viewBox.width,
      height: fanModel.viewBox.height,
    }),
    [fanModel.viewBox.width, fanModel.viewBox.height]
  );

  const legendSlot =
    colorMode !== 'branch' || showResearchClues ? (
      <TreeColorLegend
        surface="fan"
        colorMode={colorMode}
        colorItems={colorOverlay.legendItems}
        showResearchClues={showResearchClues}
        clueItems={researchCluesOverlay.legendItems}
        activeFilterKey={activeLegendKey}
        onToggleFilterKey={onToggleLegendFilterKey}
        onClearFilter={onClearLegendFilter}
      />
    ) : null;

  const viewportOverlay = (
    <TreeZoomControls
      controlsRef={fanControlsRef}
      getZoom={fanViewport.getZoom}
      getViewportSnapshot={fanViewport.getViewportSnapshot}
      subscribeTransform={fanViewport.subscribeTransform}
      onPan={handleFanPan}
      onZoomIn={handleFanZoomIn}
      onZoomOut={handleFanZoomOut}
      onFit={fanViewport.animateFitToViewport}
      onResetZoom={fanViewport.handleDiagramResetZoom}
    />
  );

  return (
    <Suspense fallback={null}>
      <LazyTreeFanChart
        people={allPeople}
        kinship={allKinship}
        focalPersonId={fanFocalPersonId}
        selectedPersonId={selectedPersonId}
        kinshipPathIds={kinshipPathIds}
        familyLabel={activeBranchLabel}
        fanModel={fanModel}
        layoutMode={fanLayoutMode}
        maxGenerations={fanMaxGenerations}
        onMaxGenerationsChange={onFanMaxGenerationsChange}
        currentZoom={currentZoom}
        colorByPersonId={colorMode !== 'branch' ? colorOverlay.byPersonId : null}
        dimmedPersonIds={dimmedPersonIds}
        researchClueByPersonId={showResearchClues ? researchCluesOverlay.byPersonId : null}
        legendSlot={legendSlot}
        viewportRef={fanViewportRef}
        stageRef={fanStageRef}
        stageStyle={fanStageStyle}
        onViewportPointerDown={fanInteractions.handlePointerDown}
        viewportOverlay={viewportOverlay}
        didDragMoveRef={fanInteractions.didDragMoveRef}
        onSelectPerson={onSelectPerson}
        onChangeFocalPerson={onChangeFanFocalPerson}
      />
    </Suspense>
  );
};

export interface TreeSurfaceViewportProps {
  readonly surface: TreeViewSurface;
  readonly model: ArchivalTreeModel;
  readonly diagramLayout: ArchivalDiagramLayout;
  readonly spotlight: LineageSpotlight | null;
  readonly kinshipPath?: TreeKinshipPathHighlight | null | undefined;
  readonly selectedPersonId: string | null;
  readonly totalArchivePeople: number;
  readonly allPeople: readonly Person[];
  readonly allKinship: readonly KinshipEdge[];
  readonly fanFocalPersonId: string | null;
  readonly fanModel?: FanChartModel | null | undefined;
  readonly fanLayoutMode?: FanLayoutMode | undefined;
  readonly fanMaxGenerations?: number | undefined;
  readonly onFanMaxGenerationsChange?: ((depth: number) => void) | undefined;
  readonly colorMode?: TreeColorMode | undefined;
  readonly colorOverlay?: TreeColorOverlayResult | undefined;
  readonly showResearchClues?: boolean | undefined;
  readonly researchCluesOverlay?: TreeResearchCluesOverlayResult | undefined;
  readonly activeLegendKey?: string | null | undefined;
  readonly onToggleLegendFilterKey?: ((key: string) => void) | undefined;
  readonly onClearLegendFilter?: (() => void) | undefined;
  readonly dimmedPersonIds?: ReadonlySet<string> | null | undefined;
  readonly modalOpen?: boolean | undefined;
  readonly branchFilter: string;
  readonly mode: TreeLineageMode;
  readonly maxGenerations: number | null;
  readonly activeBranchLabel: string;
  readonly branchLabelsById: ReadonlyMap<string, string>;
  readonly showBranchLabels: boolean;
  readonly personThumbMap: ReadonlyMap<string, string>;
  readonly baseUrl: string;
  readonly canEdit: boolean;
  readonly onboarding: OnboardingContextValue | null;
  readonly stageRef: React.RefObject<HTMLDivElement | null>;
  readonly minimapRef: React.RefObject<HTMLElement | null>;
  readonly controlsRef: React.RefObject<HTMLDivElement | null>;
  readonly stageStyle: React.CSSProperties;
  readonly viewport: ReturnType<typeof useTreeViewportTransform>;
  readonly onSelectPerson: (person: Person, fromKeyboard?: boolean) => void;
  readonly onChangeFanFocalPerson: (person: Person) => void;
  readonly onToggleUnionSiblings: (unionId: string) => void;
  readonly onAddPerson: () => void;
  readonly onShowFullTree: () => void;
}

const EMPTY_COLOR_OVERLAY: TreeColorOverlayResult = {
  mode: 'branch',
  byPersonId: new Map(),
  legendItems: [],
};

const EMPTY_CLUES_OVERLAY: TreeResearchCluesOverlayResult = {
  byPersonId: new Map(),
  legendItems: [],
};

const NOOP = (): void => {};

export const TreeSurfaceViewport: React.FC<TreeSurfaceViewportProps> = ({
  surface,
  model,
  diagramLayout,
  spotlight,
  kinshipPath = null,
  selectedPersonId,
  totalArchivePeople,
  allPeople,
  allKinship,
  fanFocalPersonId,
  fanModel = null,
  fanLayoutMode = 'ahnentafel',
  fanMaxGenerations = 5,
  onFanMaxGenerationsChange = NOOP,
  colorMode = 'branch',
  colorOverlay = EMPTY_COLOR_OVERLAY,
  showResearchClues = false,
  researchCluesOverlay = EMPTY_CLUES_OVERLAY,
  activeLegendKey = null,
  onToggleLegendFilterKey = NOOP,
  onClearLegendFilter = NOOP,
  dimmedPersonIds = null,
  modalOpen = false,
  branchFilter,
  mode,
  maxGenerations,
  activeBranchLabel,
  personThumbMap,
  baseUrl,
  canEdit,
  onboarding,
  stageRef,
  minimapRef,
  controlsRef,
  stageStyle,
  viewport,
  onSelectPerson,
  onChangeFanFocalPerson,
  onToggleUnionSiblings,
  onAddPerson,
  onShowFullTree,
}) => {
  const { centerDiagramOnPoint, animateToTransform, animationTargetRef, transformRef, handleDiagramZoomBy } =
    viewport;

  const handleMinimapNavigateToPoint = useCallback(
    (gx: number, gy: number) => {
      centerDiagramOnPoint(gx, gy, false);
    },
    [centerDiagramOnPoint]
  );

  const handleMinimapPanBy = useCallback(
    (dx: number, dy: number) => {
      const base = animationTargetRef.current ?? transformRef.current;
      animateToTransform({ zoom: base.zoom, pan: { x: base.pan.x + dx, y: base.pan.y + dy } }, 120);
    },
    [animateToTransform, animationTargetRef, transformRef]
  );

  const handleControlsPan = useCallback(
    (direction: CanvasPanDirection) => {
      const step = 120;
      const base = animationTargetRef.current ?? transformRef.current;
      const dx = direction === 'left' ? step : direction === 'right' ? -step : 0;
      const dy = direction === 'up' ? step : direction === 'down' ? -step : 0;
      animateToTransform({ zoom: base.zoom, pan: { x: base.pan.x + dx, y: base.pan.y + dy } }, 140);
    },
    [animateToTransform, animationTargetRef, transformRef]
  );

  const handleControlsZoomIn = useCallback(() => {
    handleDiagramZoomBy(1.28);
  }, [handleDiagramZoomBy]);

  const handleControlsZoomOut = useCallback(() => {
    handleDiagramZoomBy(1 / 1.28);
  }, [handleDiagramZoomBy]);

  if (model.totalVisibleCount === 0 && surface !== 'fan') {
    return (
      <TreeEmptyState
        totalArchivePeople={totalArchivePeople}
        canEdit={canEdit}
        onboarding={onboarding}
        hasResettableFilter={branchFilter !== 'all' || mode !== 'full' || maxGenerations !== null}
        onAddPerson={onAddPerson}
        onShowFullTree={onShowFullTree}
      />
    );
  }

  if (surface === 'fan') {
    if (totalArchivePeople === 0 || !fanModel?.focalPerson) {
      return (
        <TreeEmptyState
          totalArchivePeople={totalArchivePeople}
          canEdit={canEdit}
          onboarding={onboarding}
          hasResettableFilter={false}
          onAddPerson={onAddPerson}
          onShowFullTree={onShowFullTree}
        />
      );
    }
    return (
      <FanPanZoomSurface
        allPeople={allPeople}
        allKinship={allKinship}
        fanFocalPersonId={fanFocalPersonId}
        fanModel={fanModel}
        fanLayoutMode={fanLayoutMode}
        fanMaxGenerations={fanMaxGenerations}
        onFanMaxGenerationsChange={onFanMaxGenerationsChange}
        selectedPersonId={selectedPersonId}
        kinshipPathIds={kinshipPath?.personIds ?? null}
        activeBranchLabel={activeBranchLabel}
        colorMode={colorMode}
        colorOverlay={colorOverlay}
        showResearchClues={showResearchClues}
        researchCluesOverlay={researchCluesOverlay}
        activeLegendKey={activeLegendKey}
        onToggleLegendFilterKey={onToggleLegendFilterKey}
        onClearLegendFilter={onClearLegendFilter}
        dimmedPersonIds={dimmedPersonIds}
        modalOpen={modalOpen}
        onSelectPerson={onSelectPerson}
        onChangeFanFocalPerson={onChangeFanFocalPerson}
      />
    );
  }

  return (
    <>
      <div ref={stageRef} className={cx(treePageStyles, 'tree-stage')} style={stageStyle}>
        <TreeOrthogonalCanvas
          layout={diagramLayout}
          spotlight={spotlight}
          kinshipPath={kinshipPath}
          selectedPersonId={selectedPersonId}
          anchorPersonId={model.anchorPersonId}
          colorByPersonId={colorMode !== 'branch' ? colorOverlay.byPersonId : null}
          dimmedPersonIds={dimmedPersonIds}
          researchClueByPersonId={showResearchClues ? researchCluesOverlay.byPersonId : null}
          semanticZoom={viewport.semanticZoom}
          activeBranchLabel={activeBranchLabel}
          personThumbMap={personThumbMap}
          baseUrl={baseUrl}
          onSelectPerson={onSelectPerson}
          onToggleUnionSiblings={onToggleUnionSiblings}
          onFocusRect={viewport.ensureDiagramRectInSafeViewport}
          getViewportSnapshot={viewport.getViewportSnapshot}
          subscribeTransform={viewport.subscribeTransform}
        />
      </div>

      {(colorMode !== 'branch' || showResearchClues) && (
        <TreeColorLegend
          surface="diagram"
          colorMode={colorMode}
          colorItems={colorOverlay.legendItems}
          showResearchClues={showResearchClues}
          clueItems={researchCluesOverlay.legendItems}
          activeFilterKey={activeLegendKey}
          onToggleFilterKey={onToggleLegendFilterKey}
          onClearFilter={onClearLegendFilter}
        />
      )}

      {diagramLayout.nodes.length > 0 && (
        <TreeMinimap
          minimapRef={minimapRef}
          layout={diagramLayout}
          spotlight={spotlight}
          kinshipPath={kinshipPath}
          selectedPersonId={selectedPersonId}
          anchorPersonId={model.anchorPersonId}
          getViewportSnapshot={viewport.getViewportSnapshot}
          subscribeTransform={viewport.subscribeTransform}
          onNavigateToPoint={handleMinimapNavigateToPoint}
          onPanBy={handleMinimapPanBy}
          onFit={viewport.animateFitToViewport}
        />
      )}

      <TreeZoomControls
        controlsRef={controlsRef}
        getZoom={viewport.getZoom}
        getViewportSnapshot={viewport.getViewportSnapshot}
        subscribeTransform={viewport.subscribeTransform}
        onPan={handleControlsPan}
        onZoomIn={handleControlsZoomIn}
        onZoomOut={handleControlsZoomOut}
        onFit={viewport.animateFitToViewport}
        onResetZoom={viewport.handleDiagramResetZoom}
      />
    </>
  );
};
