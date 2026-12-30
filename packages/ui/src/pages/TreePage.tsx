import type { Person } from '@kinloom/core';
import type React from 'react';
import { Suspense, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigationType, useSearchParams } from 'react-router-dom';
import canvasSurfaceStyles from '../components/CanvasSurfacePrimitives.module.css';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { lazyImport } from '../components/lazyImport.js';
import { TreeKinshipPathBanner } from '../components/tree/TreeKinshipPathBanner.js';
import { TreeToolbar } from '../components/tree/TreeToolbar.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { isRedactedLivingPlaceholder, type TreeViewSurface } from '../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../lib/cx.js';
import { resolvePersonPortraitUrl } from '../lib/personPortrait.js';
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

const LazyTreeFocusDrawer = lazyImport(async () => {
  const m = await import('../components/tree/TreeFocusDrawer.js');
  return { default: m.TreeFocusDrawer };
});

function isPersonLivingOrRedacted(person: Person | null): boolean {
  return Boolean(person && (person.is_living || isRedactedLivingPlaceholder(person)));
}

export function resolveTreeShareMetadata(params: {
  readonly surface: TreeViewSurface;
  readonly selectedPerson: Person | null;
  readonly activeAnchorPerson: Person | null;
  readonly fanFocalPerson: Person | null;
  readonly activeBranchLabel: string;
}): { readonly isLiving: boolean; readonly pageTitle: string } {
  const { surface, selectedPerson, activeAnchorPerson, fanFocalPerson, activeBranchLabel } = params;
  if (surface === 'fan') {
    const fanPerson = activeAnchorPerson ?? fanFocalPerson;
    const isLiving = isPersonLivingOrRedacted(fanPerson) || isPersonLivingOrRedacted(selectedPerson);
    const pageTitle =
      fanPerson && !isLiving
        ? `${fanPerson.full_name} — ${KINLOOM_VOCABULARY.tree.fanPageTitleSuffix}`
        : formatTreeLabelWithSuffix(activeBranchLabel, KINLOOM_VOCABULARY.tree.fanPageTitleSuffix);
    return { isLiving, pageTitle };
  }
  const isLiving = isPersonLivingOrRedacted(selectedPerson) || isPersonLivingOrRedacted(activeAnchorPerson);
  const pageTitle =
    selectedPerson && !isLiving
      ? `${selectedPerson.full_name} — ${KINLOOM_VOCABULARY.tree.pageTitleSuffix}`
      : formatTreeLabelWithSuffix(activeBranchLabel, KINLOOM_VOCABULARY.tree.pageTitleSuffix);
  return { isLiving, pageTitle };
}

function TreePageOverlays({
  createPersonOpen,
  wallPrintOpen,
  bundle,
  familyName,
  baseUrl,
  branches,
  initialFocalPersonId,
  onCloseCreatePerson,
  onCloseWallPrint,
}: {
  readonly createPersonOpen: boolean;
  readonly wallPrintOpen: boolean;
  readonly bundle: NonNullable<ReturnType<typeof useArchiveData>['bundle']>;
  readonly familyName: string;
  readonly baseUrl: string;
  readonly branches: ReturnType<typeof useArchiveData>['siteConfig']['branches'];
  readonly initialFocalPersonId: string | null;
  readonly onCloseCreatePerson: () => void;
  readonly onCloseWallPrint: () => void;
}) {
  return (
    <>
      {createPersonOpen && (
        <Suspense fallback={null}>
          <CreateEntityModal open={createPersonOpen} defaultKind="person" onClose={onCloseCreatePerson} />
        </Suspense>
      )}
      {wallPrintOpen && (
        <Suspense fallback={null}>
          <ArchivalWallPrintModal
            open={wallPrintOpen}
            bundle={bundle}
            familyName={familyName}
            baseUrl={baseUrl}
            branches={branches}
            initialFocalPersonId={initialFocalPersonId}
            onClose={onCloseWallPrint}
          />
        </Suspense>
      )}
    </>
  );
}

const DIAGRAM_ZOOM_RESET_THRESHOLD = 45;

function computeTreeSurfaceChangePatch(params: {
  readonly nextSurface: ReturnType<typeof useTreeDerivedModel>['surface'];
  readonly zoomPercent: number;
  readonly resetDiagramZoom: () => void;
  readonly selectedPerson: Person | null;
  readonly activeAnchorPerson: Person | null;
}) {
  if (params.nextSurface === 'diagram' && params.zoomPercent < DIAGRAM_ZOOM_RESET_THRESHOLD) {
    params.resetDiagramZoom();
  }
  const anchorSlug =
    params.nextSurface === 'fan' && params.selectedPerson && !params.activeAnchorPerson
      ? params.selectedPerson.slug
      : undefined;
  return { surface: params.nextSurface, ...(anchorSlug ? { anchorSlug } : {}) };
}

function TreeMainContent({
  state,
  bundle,
  baseUrl,
  placesById,
  capabilities,
  onboarding,
  viewport,
  interactions,
  actions,
  containerRef,
  stageRef,
  toolbarRef,
  controlsRef,
  minimapRef,
  stageStyle,
  mobileSearchOpen,
  setMobileSearchOpen,
  modalOpen,
  onOpenCreatePerson,
  onOpenWallPrint,
}: {
  readonly state: ReturnType<typeof useTreeDerivedModel>;
  readonly bundle: NonNullable<ReturnType<typeof useArchiveData>['bundle']>;
  readonly baseUrl: string;
  readonly placesById: ReturnType<typeof useArchiveData>['placesById'];
  readonly capabilities: ReturnType<typeof useArchiveData>['capabilities'];
  readonly onboarding: ReturnType<typeof useOptionalOnboarding>;
  readonly viewport: ReturnType<typeof useTreeViewportTransform>;
  readonly interactions: ReturnType<typeof useTreeCanvasInteractions>;
  readonly actions: ReturnType<typeof useTreePageActions>;
  readonly containerRef: React.RefObject<HTMLElement | null>;
  readonly stageRef: React.RefObject<HTMLDivElement | null>;
  readonly toolbarRef: React.RefObject<HTMLDivElement | null>;
  readonly controlsRef: React.RefObject<HTMLDivElement | null>;
  readonly minimapRef: React.RefObject<HTMLElement | null>;
  readonly stageStyle: React.CSSProperties;
  readonly mobileSearchOpen: boolean;
  readonly setMobileSearchOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly modalOpen: boolean;
  readonly onOpenCreatePerson: () => void;
  readonly onOpenWallPrint: () => void;
}) {
  const shareMeta = resolveTreeShareMetadata({
    surface: state.surface,
    selectedPerson: state.selectedPerson,
    activeAnchorPerson: state.activeAnchorPerson,
    fanFocalPerson: state.fanFocalPerson,
    activeBranchLabel: state.activeBranchLabel,
  });
  const isFanSurface = state.surface === 'fan';
  const showBranchLabels = state.branchFilter === 'all' && state.populatedBranches.length > 1;
  const searchContext = useMemo(
    () => ({
      people: bundle.people,
      buildMode: bundle.meta.build_mode,
      model: state.model,
      defaultBranchId: state.defaultBranchId,
      branchLabelsById: state.branchLabelsById,
    }),
    [bundle.people, bundle.meta.build_mode, state.model, state.defaultBranchId, state.branchLabelsById]
  );

  const handleSurfaceChange = (nextSurface: typeof state.surface) => {
    const currentZoom = viewport.getZoom ? viewport.getZoom() : viewport.getViewportSnapshot().zoom;
    const patch = computeTreeSurfaceChangePatch({
      nextSurface,
      zoomPercent: Math.round(currentZoom * 100),
      resetDiagramZoom: viewport.handleDiagramResetZoom,
      selectedPerson: state.selectedPerson,
      activeAnchorPerson: state.activeAnchorPerson,
    });
    state.commitTreeSearchParams(patch);
    setMobileSearchOpen(false);
  };

  return (
    <main
      id="main-content"
      ref={containerRef}
      className={joinClasses(
        cx(canvasSurfaceStyles, 'tree-page'),
        cx(treePageStyles, `tree-page-${state.surface}`)
      )}
      data-surface={state.surface}
      data-mode="full"
      data-has-selection={state.selectedPerson ? 'true' : undefined}
      onPointerDown={interactions.handlePointerDown}
    >
      <h1 className={cx(canvasSurfaceStyles, 'canvas-sr-heading')}>
        {formatTreeLabelWithSuffix(
          state.activeBranchLabel,
          isFanSurface ? KINLOOM_VOCABULARY.tree.fanPageTitleSuffix : KINLOOM_VOCABULARY.tree.pageTitleSuffix
        )}
      </h1>

      <TreeToolbar
        shellRef={toolbarRef}
        populatedBranches={state.populatedBranches}
        branchCounts={state.branchCounts}
        branchFilter={state.branchFilter}
        onBranchFilterChange={actions.handleBranchFilterChange}
        surface={state.surface}
        onSurfaceChange={handleSurfaceChange}
        searchContext={searchContext}
        onSelectSearchPerson={actions.handleFocusAndCenterPerson}
        mobileSearchOpen={mobileSearchOpen}
        onMobileSearchOpenChange={setMobileSearchOpen}
        canEdit={capabilities.canEdit}
        onAddPerson={onOpenCreatePerson}
        onOpenWallPrint={onOpenWallPrint}
        activeAnchor={state.fanFocalPerson}
        onSelectAnchor={actions.handleSelectAnchorPerson}
        onResetAnchor={actions.handleResetAnchor}
        colorMode={state.colorMode}
        onColorModeChange={state.setColorMode}
        showResearchClues={state.showResearchClues}
        onShowResearchCluesChange={state.setShowResearchClues}
        fanLayoutMode={state.fanLayoutMode}
        onFanLayoutModeChange={state.setFanLayoutMode}
        fanMaxGenerations={state.fanMaxGenerations}
        onFanMaxGenerationsChange={state.setFanMaxGenerations}
        sharePageTitle={shareMeta.pageTitle}
        shareIsLiving={shareMeta.isLiving}
      />

      {state.kinshipPath && (
        <TreeKinshipPathBanner kinshipPath={state.kinshipPath} onClearPath={actions.handleClearKinshipPath} />
      )}

      <TreeSurfaceViewport
        surface={state.surface}
        model={state.model}
        diagramLayout={state.diagramLayout}
        spotlight={state.spotlight}
        kinshipPath={state.kinshipPath}
        selectedPersonId={state.selectedPerson?.id ?? null}
        totalArchivePeople={bundle.people.length}
        allPeople={bundle.people}
        allKinship={bundle.kinship}
        fanFocalPersonId={state.fanFocalPerson?.id ?? null}
        fanModel={state.fanModel}
        fanLayoutMode={state.fanLayoutMode}
        fanMaxGenerations={state.fanMaxGenerations}
        onFanMaxGenerationsChange={state.setFanMaxGenerations}
        colorMode={state.colorMode}
        colorOverlay={state.colorOverlay}
        showResearchClues={state.showResearchClues}
        researchCluesOverlay={state.researchCluesOverlay}
        activeLegendKey={state.activeLegendKey}
        onToggleLegendFilterKey={state.toggleLegendFilterKey}
        onClearLegendFilter={state.clearLegendFilter}
        dimmedPersonIds={state.dimmedPersonIds}
        modalOpen={modalOpen}
        branchFilter={state.branchFilter}
        mode={state.mode}
        maxGenerations={state.maxGenerations}
        activeBranchLabel={state.activeBranchLabel}
        branchLabelsById={state.branchLabelsById}
        showBranchLabels={showBranchLabels}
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
        onChangeFanFocalPerson={actions.handleSelectAnchorPerson}
        onToggleUnionSiblings={actions.handleToggleUnionSiblings}
        onAddPerson={onOpenCreatePerson}
        onShowFullTree={() =>
          state.commitTreeSearchParams({ branch: 'all', mode: 'full', maxGenerations: null })
        }
      />

      {state.selectedPerson && (
        <Suspense fallback={null}>
          <LazyTreeFocusDrawer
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
            activeAnchorPersonId={isFanSurface ? (state.fanFocalPerson?.id ?? null) : null}
            onSetAnchorPerson={isFanSurface ? actions.handleSelectAnchorPerson : undefined}
            onResetAnchor={isFanSurface ? actions.handleResetAnchor : undefined}
          />
        </Suspense>
      )}

      <output className={'visually-hidden'} aria-live="polite">
        {actions.liveAnnouncement}
      </output>
    </main>
  );
}

export const TreePage: React.FC = () => {
  const { siteConfig, baseUrl, bundle, placesById, capabilities, loading } = useArchiveData();
  const onboarding = useOptionalOnboarding();
  const location = useLocation();
  const navigationType = useNavigationType();
  const [searchParams, setSearchParams] = useSearchParams();

  const state = useTreeDerivedModel({
    bundle,
    siteConfig,
    placesById,
    searchParams,
    setSearchParams,
    locationKey: location.key,
    navigationType,
  });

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

  return (
    <div className={cx(treePageStyles, `tree-shell tree-shell-${state.surface}`)}>
      <ExplorerTopBar canvasChromeCollapsible={state.surface === 'diagram'} />
      <TreeMainContent
        state={state}
        bundle={bundle}
        baseUrl={baseUrl}
        placesById={placesById}
        capabilities={capabilities}
        onboarding={onboarding}
        viewport={viewport}
        interactions={interactions}
        actions={actions}
        containerRef={containerRef}
        stageRef={stageRef}
        toolbarRef={toolbarRef}
        controlsRef={controlsRef}
        minimapRef={minimapRef}
        stageStyle={stageStyle}
        mobileSearchOpen={mobileSearchOpen}
        setMobileSearchOpen={setMobileSearchOpen}
        modalOpen={createPersonOpen || wallPrintOpen}
        onOpenCreatePerson={() => setCreatePersonOpen(true)}
        onOpenWallPrint={() => setWallPrintOpen(true)}
      />
      <TreePageOverlays
        createPersonOpen={createPersonOpen}
        wallPrintOpen={wallPrintOpen}
        bundle={bundle}
        familyName={siteConfig.site.familyName}
        baseUrl={baseUrl}
        branches={siteConfig.branches}
        initialFocalPersonId={
          state.selectedPerson?.id ?? state.fanFocalPerson?.id ?? state.model.pivotPersonId ?? null
        }
        onCloseCreatePerson={() => setCreatePersonOpen(false)}
        onCloseWallPrint={() => setWallPrintOpen(false)}
      />
    </div>
  );
};
