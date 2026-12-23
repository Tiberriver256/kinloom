import type { Person } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../lib/cx.js';
import type { KinshipLoomLabelPlacement } from '../../lib/tree/kinshipLoomModel.js';
import {
  computeKinshipLoomLabelPlacements,
  computeKinshipLoomLayout,
  computeKinshipLoomSpotlight,
} from '../../lib/tree/kinshipLoomModel.js';
import type { ArchivalTreeModel } from '../../lib/tree/types.js';
import loomStyles from './TreeKinshipLoom.module.css';
import {
  KinshipLoomHeaderBar,
  KinshipLoomSvgCanvas,
  KinshipLoomZoomControls,
} from './TreeKinshipLoomParts.js';
import {
  buildLoomDotSpatialIndex,
  computeVisibleLabelIds,
  findClickedLoomPerson,
  getIsCompactLoomViewport,
  LOOM_COMPACT_HEIGHT,
  LOOM_COMPACT_WIDTH,
  refineLoomLabelPlacements,
  resolveFocalPersonId,
} from './treeKinshipLoomHelpers.js';
import { useKinshipLoomViewport } from './useKinshipLoomViewport.js';

export interface TreeKinshipLoomProps {
  readonly model: ArchivalTreeModel;
  readonly selectedPersonId: string | null;
  readonly familyLabel: string;
  readonly onSelectPerson: (person: Person, fromKeyboard: boolean) => void;
  readonly onReturnToChart?: () => void;
  readonly onSwitchToRoll?: () => void;
}

function handleLoomNodeKeyEvent(params: {
  readonly e: React.KeyboardEvent<SVGGElement>;
  readonly index: number;
  readonly person: Person;
  readonly nodeCount: number;
  readonly nodeRefs: readonly (SVGGElement | null)[];
  readonly onSelectPerson: (person: Person, fromKeyboard: boolean) => void;
  readonly onClearPreviews: () => void;
}): void {
  const { e, index, person, nodeCount, nodeRefs, onSelectPerson, onClearPreviews } = params;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    onSelectPerson(person, true);
  } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    e.preventDefault();
    nodeRefs[(index + 1) % nodeCount]?.focus();
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    e.preventDefault();
    nodeRefs[(index - 1 + nodeCount) % nodeCount]?.focus();
  } else if (e.key === 'Escape') {
    onClearPreviews();
  }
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
  const nodeRefs = useRef<Array<SVGGElement | null>>([]);
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const pointerInteractionRef = useRef<boolean>(false);
  const labelPlacementsRef = useRef<ReadonlyMap<string, KinshipLoomLabelPlacement>>(new Map());

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const onGlobalKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Tab' || e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') {
        pointerInteractionRef.current = false;
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown, true);
    return (): void => {
      window.removeEventListener('keydown', onGlobalKeyDown, true);
    };
  }, []);

  const hoveredPersonId = hoverPreview?.selectionKey === selectedPersonId ? hoverPreview.personId : null;
  const focusedPersonId = focusPreview?.selectionKey === selectedPersonId ? focusPreview.personId : null;

  const initialCompact = getIsCompactLoomViewport();
  const baseLayout = useMemo(
    () =>
      initialCompact
        ? computeKinshipLoomLayout({ model, width: LOOM_COMPACT_WIDTH, height: LOOM_COMPACT_HEIGHT })
        : computeKinshipLoomLayout({ model }),
    [model, initialCompact]
  );

  const viewport = useKinshipLoomViewport({
    layout: baseLayout,
    selectedPersonId,
    focusedPersonId,
    labelPlacementsRef,
    scrollWrapRef,
    svgRef,
  });

  const layout = useMemo(
    () =>
      viewport.isCompactViewport
        ? computeKinshipLoomLayout({ model, width: LOOM_COMPACT_WIDTH, height: LOOM_COMPACT_HEIGHT })
        : computeKinshipLoomLayout({ model }),
    [model, viewport.isCompactViewport]
  );

  const activeTraceId = focusedPersonId ?? hoveredPersonId ?? selectedPersonId;
  const spotlight = useMemo(() => computeKinshipLoomSpotlight(model, activeTraceId), [model, activeTraceId]);
  const nodeById = useMemo(() => new Map(layout.nodes.map((n) => [n.person.id, n])), [layout.nodes]);
  const dotSpatialIndex = useMemo(() => buildLoomDotSpatialIndex(layout.nodes), [layout.nodes]);
  const activeTracePerson = useMemo(
    () => (activeTraceId ? (nodeById.get(activeTraceId)?.person ?? null) : null),
    [nodeById, activeTraceId]
  );
  const focalPersonId = useMemo(
    () => resolveFocalPersonId(activeTraceId, layout.nodes, model.pivotPersonId),
    [activeTraceId, layout.nodes, model.pivotPersonId]
  );
  const visibleLabelIds = useMemo(
    () =>
      computeVisibleLabelIds({
        nodes: layout.nodes,
        spotlight,
        activeTraceId,
        focalPersonId,
        isCompactViewport: viewport.isCompactViewport,
        model,
      }),
    [layout.nodes, spotlight, activeTraceId, focalPersonId, viewport.isCompactViewport, model]
  );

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
      nodeById,
      dotSpatialIndex,
    });
  }, [
    layout.nodes,
    visibleLabelIds,
    layout.width,
    layout.height,
    focalPersonId,
    spotlight,
    nodeById,
    dotSpatialIndex,
  ]);

  useLayoutEffect(() => {
    labelPlacementsRef.current = labelPlacements;
  }, [labelPlacements]);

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
      const rect = svgRef.current?.getBoundingClientRect();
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
      const hit = findClickedLoomPerson({
        svg: svgRef.current,
        clientX: e.clientX,
        clientY: e.clientY,
        layoutWidth: layout.width,
        layoutHeight: layout.height,
        nodes: layout.nodes,
        labelPlacements,
        nodeById,
      });
      if (!hit) {
        return;
      }
      if (hit.snappedToNode) {
        setHoverPreview(null);
        setFocusPreview(null);
      }
      onSelectPerson(hit.person, false);
    },
    [layout.nodes, nodeById, layout.width, layout.height, labelPlacements, onSelectPerson]
  );

  const handleNodeKeyDown = useCallback(
    (e: React.KeyboardEvent<SVGGElement>, index: number, person: Person) => {
      handleLoomNodeKeyEvent({
        e,
        index,
        person,
        nodeCount: layout.nodes.length,
        nodeRefs: nodeRefs.current,
        onSelectPerson,
        onClearPreviews: () => {
          setHoverPreview(null);
          setFocusPreview(null);
        },
      });
    },
    [layout.nodes.length, onSelectPerson]
  );

  return (
    <section
      className={cx(loomStyles, 'kinship-loom-shell')}
      aria-label={`${familyLabel} Kinship Loom birth-year constellation`}
      data-zoom-mode={viewport.zoomMode}
      data-zoom-scale={String(viewport.zoomScale)}
      data-has-selection={selectedPersonId ? 'true' : undefined}
    >
      <KinshipLoomHeaderBar
        minYear={layout.minYear}
        maxYear={layout.maxYear}
        nodeCount={layout.nodes.length}
        activeTracePerson={activeTracePerson}
        spotlight={spotlight}
        isCompactViewport={viewport.isCompactViewport}
      />

      <div className={cx(loomStyles, 'kinship-loom-viewport')}>
        <KinshipLoomSvgCanvas
          scrollWrapRef={scrollWrapRef}
          svgRef={svgRef}
          layout={layout}
          familyLabel={familyLabel}
          hasSpotlight={spotlight !== null}
          isFitMode={viewport.isFitMode}
          svgStyle={viewport.svgStyle}
          spotlight={spotlight}
          selectedPersonId={selectedPersonId}
          keyboardFocusedPersonId={focusedPersonId}
          activeTraceId={activeTraceId}
          focalPersonId={focalPersonId}
          visibleLabelIds={visibleLabelIds}
          hitRadius={viewport.hitRadius}
          labelPlacements={labelPlacements}
          onTouchStart={viewport.handleTouchStart}
          onTouchMove={viewport.handleTouchMove}
          onTouchEnd={viewport.handleTouchEnd}
          onPointerDownSvg={() => {
            pointerInteractionRef.current = true;
          }}
          onKeyDownSvg={() => {
            pointerInteractionRef.current = false;
          }}
          onSvgClick={handleSvgClick}
          onRegisterNodeRef={registerNodeRef}
          onHoverStart={handleHoverStart}
          onHoverEnd={handleHoverEnd}
          onFocusStart={handleFocusStart}
          onFocusEnd={handleFocusEnd}
          onNodeFallbackClick={handleNodeFallbackClick}
          onNodeKeyDown={handleNodeKeyDown}
        />

        <KinshipLoomZoomControls
          isFitMode={viewport.isFitMode}
          onZoomIn={viewport.handleZoomIn}
          onZoomOut={viewport.handleZoomOut}
          onToggleFit={viewport.handleToggleFit}
        />
      </div>
    </section>
  );
};
