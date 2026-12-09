import type { Person } from '@kinloom/core';
import type React from 'react';
import { Suspense, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import canvasSurfaceStyles from '../components/CanvasSurfacePrimitives.module.css';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { lazyImport } from '../components/lazyImport.js';
import { TreeFocusDrawer } from '../components/tree/TreeFocusDrawer.js';
import { TreeToolbar } from '../components/tree/TreeToolbar.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { isRedactedLivingPlaceholder } from '../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../lib/cx.js';
import { resolvePersonPortraitUrl } from '../lib/personPortrait.js';
import { KINSHIP_LOOM_ZOOM_THRESHOLD } from '../lib/tree/kinshipLoomModel.js';
import { formatTreeLabelWithSuffix, KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import treePageStyles from './TreePage.module.css';
import { TreeLoadingSkeleton } from './tree/TreeLoadingSkeleton.js';
import { TreeSurfaceViewport } from './tree/TreeSurfaceViewport.js';
import { useTreeCanvasInteractions } from './tree/useTreeCanvasInteractions.js';
import { useTreeDerivedModel } from './tree/useTreeDerivedModel.js';
import { useTreePageActions } from './tree/useTreePageActions.js';
import { useTreeViewportTransform } from './tree/useTreeViewportTransform.js';

const ArchivalWallPrintModal = lazyImport(async () => {
  const m = await import('../components/ArchivalWallPrintModal.js');
  return { default: m.ArchivalWallPrintModal };
});

const CreateEntityModal = lazyImport(async () => {
  const m = await import('../components/wiki/CreateEntityModal.js');
  return { default: m.CreateEntityModal };
});

function resolveTreeShareMetadata(
  selectedPerson: Person | null,
  activeBranchLabel: string
): { isLiving: boolean; pageTitle: string } {
  const isLiving = Boolean(
    selectedPerson && (selectedPerson.is_living || isRedactedLivingPlaceholder(selectedPerson))
  );
  const pageTitle =
    selectedPerson && !isLiving
      ? `${selectedPerson.full_name} — ${KINLOOM_VOCABULARY.tree.pageTitleSuffix}`
      : `${activeBranchLabel} ${KINLOOM_VOCABULARY.tree.pageTitleSuffix}`;
  return { isLiving, pageTitle };
}

export const TreePage: React.FC = () => {
  const { siteConfig, baseUrl, bundle, placesById, capabilities, loading } = useArchiveData();
  const onboarding = useOptionalOnboarding();
  const [searchParams, setSearchParams] = useSearchParams();

  const state = useTreeDerivedModel({ bundle, siteConfig, placesById, searchParams, setSearchParams });

  const [createPersonOpen, setCreatePersonOpen] = useState<boolean>(false);
  const [wallPrintOpen, setWallPrintOpen] = useState<boolean>(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState<boolean>(false);

  const containerRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const minimapRef = useRef<HTMLElement | null>(null);

  const isReady = !loading && Boolean(bundle);
  const viewport = useTreeViewportTransform({
    diagramLayout: state.diagramLayout,
    containerRef,
    stageRef,
    toolbarRef,
    controlsRef,
    minimapRef,
  });
  const interactions = useTreeCanvasInteractions({
    isReady,
    surface: state.surface,
    createPersonOpen: createPersonOpen || wallPrintOpen,
    containerRef,
    viewport,
  });
  const actions = useTreePageActions({
    bundle,
    isReady,
    searchParams,
    state,
    viewport,
    didDragMoveRef: interactions.didDragMoveRef,
    containerRef,
    createPersonOpen,
    wallPrintOpen,
    onboarding,
    setMobileSearchOpen,
  });

  const stageStyle = useMemo(
    () => ({
      width: state.diagramLayout.bounds.maxX - state.diagramLayout.bounds.minX,
      height: state.diagramLayout.bounds.maxY - state.diagramLayout.bounds.minY,
    }),
    [state.diagramLayout.bounds]
  );

  if (loading || !bundle) {
    return <TreeLoadingSkeleton surface={state.surface} activeBranchLabel={state.activeBranchLabel} />;
  }

  const shareMeta = resolveTreeShareMetadata(state.selectedPerson, state.activeBranchLabel);

  return (
    <div className={cx(treePageStyles, `tree-shell tree-shell-${state.surface}`)}>
      <ExplorerTopBar canvasChromeCollapsible={state.surface !== 'roll'} />
      <main
        id="main-content"
        ref={containerRef}
        className={joinClasses(
          cx(canvasSurfaceStyles, 'tree-page'),
          cx(treePageStyles, `tree-page-${state.surface}`)
        )}
        data-surface={state.surface}
        data-mode={state.model.effectiveMode}
        data-depth={state.maxGenerations !== null ? String(state.maxGenerations) : undefined}
        data-has-selection={state.selectedPerson ? 'true' : undefined}
        onPointerDown={interactions.handlePointerDown}
      >
        <h1 className={cx(canvasSurfaceStyles, 'canvas-sr-heading')}>
          {formatTreeLabelWithSuffix(state.activeBranchLabel, KINLOOM_VOCABULARY.tree.pageTitleSuffix)}
        </h1>

        <TreeToolbar
          shellRef={toolbarRef}
          populatedBranches={state.populatedBranches}
          branchCounts={state.branchCounts}
          branchFilter={state.branchFilter}
          onBranchFilterChange={actions.handleBranchFilterChange}
          showDirectToggle={state.showDirectToggle}
          mode={state.model.effectiveMode}
          activeCount={state.branchCounts[state.branchFilter] ?? state.model.totalVisibleCount}
          onModeChange={(nextMode) => {
            state.setMode(nextMode);
            state.setExpandedUnionIds(new Set());
            setMobileSearchOpen(false);
            state.commitTreeSearchParams({ mode: nextMode });
          }}
          surface={state.surface}
          onSurfaceChange={(nextSurface) => {
            state.setSurface(nextSurface);
            if (nextSurface === 'diagram' && viewport.zoomPercent < KINSHIP_LOOM_ZOOM_THRESHOLD) {
              viewport.handleDiagramResetZoom();
            }
            setMobileSearchOpen(false);
            state.commitTreeSearchParams({ surface: nextSurface });
          }}
          searchQuery={state.searchQuery}
          onSearchQueryChange={state.setSearchQuery}
          searchCandidates={state.searchCandidates}
          onSelectSearchPerson={actions.handleFocusAndCenterPerson}
          mobileSearchOpen={mobileSearchOpen}
          onMobileSearchOpenChange={setMobileSearchOpen}
          canEdit={capabilities.canEdit}
          onAddPerson={() => {
            setCreatePersonOpen(true);
          }}
          onOpenWallPrint={() => {
            setWallPrintOpen(true);
          }}
          activeAnchor={state.activeAnchorPerson}
          anchorQuery={state.anchorQuery}
          onAnchorQueryChange={state.setAnchorQuery}
          anchorCandidates={state.anchorCandidates}
          onSelectAnchor={actions.handleSelectAnchorPerson}
          onResetAnchor={actions.handleResetAnchor}
          maxGenerations={state.maxGenerations}
          onMaxGenerationsChange={actions.handleMaxGenerationsChange}
          sharePageTitle={shareMeta.pageTitle}
          shareIsLiving={shareMeta.isLiving}
        />

        <TreeSurfaceViewport
          surface={state.surface}
          model={state.model}
          diagramLayout={state.diagramLayout}
          spotlight={state.spotlight}
          selectedPersonId={state.selectedPerson?.id ?? null}
          totalArchivePeople={bundle.people.length}
          branchFilter={state.branchFilter}
          mode={state.mode}
          maxGenerations={state.maxGenerations}
          activeBranchLabel={state.activeBranchLabel}
          branchLabelsById={state.branchLabelsById}
          showBranchLabels={state.branchFilter === 'all' && state.populatedBranches.length > 1}
          personThumbMap={state.personThumbMap}
          baseUrl={baseUrl}
          canEdit={capabilities.canEdit}
          onboarding={onboarding}
          stageRef={stageRef}
          minimapRef={minimapRef}
          controlsRef={controlsRef}
          stageStyle={stageStyle}
          viewport={viewport}
          onSelectPerson={actions.handleSelectPerson}
          onToggleUnionSiblings={actions.handleToggleUnionSiblings}
          onAddPerson={() => {
            setCreatePersonOpen(true);
          }}
          onShowFullTree={() => {
            state.setBranchFilter('all');
            state.setMode('full');
            state.setMaxGenerations(null);
            state.commitTreeSearchParams({ branch: 'all', mode: 'full', maxGenerations: null });
          }}
        />

        {state.selectedPerson && (
          <TreeFocusDrawer
            person={state.selectedPerson}
            model={state.model}
            spotlight={state.spotlight}
            placesById={placesById}
            thumbUrl={resolvePersonPortraitUrl(state.selectedPerson, state.personThumbMap)}
            baseUrl={baseUrl}
            surface={state.surface}
            focusRequestSeq={actions.drawerFocusRequestSeq}
            onSelectPerson={actions.handleFocusAndCenterPerson}
            onClearFocus={actions.handleClearFocus}
            activeAnchorPersonId={state.model.anchorPersonId}
            onSetAnchorPerson={actions.handleSelectAnchorPerson}
            onResetAnchor={actions.handleResetAnchor}
          />
        )}

        <output className={'visually-hidden'} aria-live="polite">
          {actions.liveAnnouncement}
        </output>
      </main>
      {createPersonOpen && (
        <Suspense fallback={null}>
          <CreateEntityModal
            open={createPersonOpen}
            defaultKind="person"
            onClose={() => {
              setCreatePersonOpen(false);
            }}
          />
        </Suspense>
      )}
      {wallPrintOpen && (
        <Suspense fallback={null}>
          <ArchivalWallPrintModal
            open={wallPrintOpen}
            bundle={bundle}
            familyName={siteConfig.site.familyName}
            baseUrl={baseUrl}
            branches={siteConfig.branches}
            initialFocalPersonId={state.selectedPerson?.id ?? state.activeAnchorPerson?.id ?? null}
            onClose={() => {
              setWallPrintOpen(false);
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
