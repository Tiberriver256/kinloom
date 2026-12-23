import type { Person } from '@kinloom/core';
import type React from 'react';
import { Suspense, useCallback } from 'react';
import { EmptyStateNotice } from '../../components/Atoms.js';
import { lazyImport } from '../../components/lazyImport.js';
import { TreeOrthogonalCanvas } from '../../components/tree/TreeOrthogonalCanvas.js';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import type {
  ArchivalDiagramLayout,
  ArchivalTreeModel,
  LineageSpotlight,
  TreeLineageMode,
  TreeViewSurface,
} from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import treePageStyles from '../TreePage.module.css';
import { TreeMinimap } from './TreeMinimap.js';
import { TreeZoomControls } from './TreeZoomControls.js';
import type { useTreeViewportTransform } from './useTreeViewportTransform.js';

const LazyTreePedigreeRoll = lazyImport(async () => {
  const module = await import('../../components/tree/TreePedigreeRoll.js');
  return { default: module.TreePedigreeRoll };
});
const LazyTreeKinshipLoom = lazyImport(async () => {
  const module = await import('../../components/tree/TreeKinshipLoom.js');
  return { default: module.TreeKinshipLoom };
});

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
        body="This archive has no people yet. Add connected relatives to build the interactive pedigree diagram and printable roll."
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
        title="No people appear in this branch or lineage view."
        body="Switch to All Branches or Full Tree to view the documented family lines."
        action={
          hasResettableFilter ? (
            <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onShowFullTree}>
              Show Full Tree
            </button>
          ) : undefined
        }
      />
    )}
  </div>
);

export interface TreeSurfaceViewportProps {
  readonly surface: TreeViewSurface;
  readonly model: ArchivalTreeModel;
  readonly diagramLayout: ArchivalDiagramLayout;
  readonly spotlight: LineageSpotlight | null;
  readonly selectedPersonId: string | null;
  readonly totalArchivePeople: number;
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
  readonly onToggleUnionSiblings: (unionId: string) => void;
  readonly onAddPerson: () => void;
  readonly onShowFullTree: () => void;
}

export const TreeSurfaceViewport: React.FC<TreeSurfaceViewportProps> = ({
  surface,
  model,
  diagramLayout,
  spotlight,
  selectedPersonId,
  totalArchivePeople,
  branchFilter,
  mode,
  maxGenerations,
  activeBranchLabel,
  branchLabelsById,
  showBranchLabels,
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
  onToggleUnionSiblings,
  onAddPerson,
  onShowFullTree,
}) => {
  const { centerDiagramOnPoint, animateToTransform, animationTargetRef, transformRef } = viewport;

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

  if (model.totalVisibleCount === 0) {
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

  if (surface === 'roll') {
    return (
      <Suspense fallback={null}>
        <LazyTreePedigreeRoll
          model={model}
          spotlight={spotlight}
          selectedPersonId={selectedPersonId}
          anchorPersonId={model.anchorPersonId}
          personThumbMap={personThumbMap}
          baseUrl={baseUrl}
          familyLabel={activeBranchLabel}
          branchLabelsById={branchLabelsById}
          showBranchLabels={showBranchLabels}
          onSelectPerson={(person) => {
            onSelectPerson(person, true);
          }}
          onToggleUnionSiblings={onToggleUnionSiblings}
        />
      </Suspense>
    );
  }

  if (surface === 'loom') {
    return (
      <Suspense fallback={null}>
        <LazyTreeKinshipLoom
          model={model}
          selectedPersonId={selectedPersonId}
          familyLabel={activeBranchLabel}
          onSelectPerson={onSelectPerson}
        />
      </Suspense>
    );
  }

  return (
    <>
      <div ref={stageRef} className={cx(treePageStyles, 'tree-stage')} style={stageStyle}>
        <TreeOrthogonalCanvas
          layout={diagramLayout}
          spotlight={spotlight}
          selectedPersonId={selectedPersonId}
          anchorPersonId={model.anchorPersonId}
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

      {diagramLayout.nodes.length > 0 && (
        <TreeMinimap
          minimapRef={minimapRef}
          layout={diagramLayout}
          spotlight={spotlight}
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
        zoomPercent={viewport.zoomPercent}
        onPan={(direction) => {
          const step = 120;
          const base = viewport.animationTargetRef.current ?? viewport.transformRef.current;
          const dx = direction === 'left' ? step : direction === 'right' ? -step : 0;
          const dy = direction === 'up' ? step : direction === 'down' ? -step : 0;
          viewport.animateToTransform(
            { zoom: base.zoom, pan: { x: base.pan.x + dx, y: base.pan.y + dy } },
            140
          );
        }}
        onZoomIn={() => {
          viewport.handleDiagramZoomBy(1.28);
        }}
        onZoomOut={() => {
          viewport.handleDiagramZoomBy(1 / 1.28);
        }}
        onFit={viewport.animateFitToViewport}
        onResetZoom={viewport.handleDiagramResetZoom}
      />
    </>
  );
};
