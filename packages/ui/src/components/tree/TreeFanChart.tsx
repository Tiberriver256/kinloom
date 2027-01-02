import type { KinshipEdge, Person } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../lib/cx.js';
import {
  buildFanChartModel,
  FAN_DEFAULT_GENERATIONS,
  type FanChartModel,
  type FanLayoutMode,
  shouldRenderFanWedgeLabel,
} from '../../lib/tree/fanChartLayout.js';
import type { TreeColorLegendItem, TreeResearchClueBadge } from '../../lib/tree/treeColorOverlays.js';
import fanStyles from './TreeFanChart.module.css';
import { FanCenterHub, FanFamilyStrip, FanWedgeItem } from './TreeFanChartParts.js';

const AHNENTAFEL_DEPTH_CHOICES = [3, 4, 5] as const;
const PROPORTIONAL_DEPTH_CHOICES = [3, 5, 6, 8, 10] as const;

export interface TreeFanChartProps {
  readonly people: readonly Person[];
  readonly kinship: readonly KinshipEdge[];
  readonly focalPersonId: string | null;
  readonly selectedPersonId: string | null;
  readonly kinshipPathIds?: ReadonlySet<string> | null | undefined;
  readonly familyLabel: string;
  readonly fanModel?: FanChartModel | undefined;
  readonly layoutMode?: FanLayoutMode | undefined;
  readonly maxGenerations?: number | undefined;
  readonly onMaxGenerationsChange?: ((depth: number) => void) | undefined;
  readonly currentZoom?: number | undefined;
  readonly colorByPersonId?: ReadonlyMap<string, TreeColorLegendItem> | null | undefined;
  readonly dimmedPersonIds?: ReadonlySet<string> | null | undefined;
  readonly researchClueByPersonId?: ReadonlyMap<string, TreeResearchClueBadge> | null | undefined;
  readonly legendSlot?: React.ReactNode | undefined;
  readonly viewportRef?: React.RefObject<HTMLDivElement | null> | undefined;
  readonly stageRef?: React.RefObject<HTMLDivElement | null> | undefined;
  readonly stageStyle?: React.CSSProperties | undefined;
  readonly onViewportPointerDown?: ((e: React.PointerEvent<HTMLElement>) => void) | undefined;
  readonly viewportOverlay?: React.ReactNode | undefined;
  readonly didDragMoveRef?: React.RefObject<boolean> | undefined;
  readonly onSelectPerson: (person: Person, fromKeyboard?: boolean) => void;
  readonly onChangeFocalPerson: (person: Person) => void;
}

function formatFanSubtitle(documentedAncestorCount: number, populatedDepth: number): string {
  if (documentedAncestorCount === 0) {
    return 'No parents recorded yet for this person. Pick another relative above or choose a spouse or child below.';
  }
  const ancestorWord = documentedAncestorCount === 1 ? 'ancestor' : 'ancestors';
  const genWord = populatedDepth === 1 ? 'generation' : 'generations';
  return `${documentedAncestorCount} documented ${ancestorWord} across ${populatedDepth} ${genWord}`;
}

export const TreeFanChart: React.FC<TreeFanChartProps> = ({
  people,
  kinship,
  focalPersonId,
  selectedPersonId,
  kinshipPathIds = null,
  familyLabel,
  fanModel: fanModelProp,
  layoutMode: layoutModeProp = 'ahnentafel',
  maxGenerations: maxGenerationsProp,
  onMaxGenerationsChange,
  currentZoom = 1,
  colorByPersonId = null,
  dimmedPersonIds = null,
  researchClueByPersonId = null,
  legendSlot = null,
  viewportRef,
  stageRef,
  stageStyle,
  onViewportPointerDown,
  viewportOverlay = null,
  didDragMoveRef,
  onSelectPerson,
  onChangeFocalPerson,
}) => {
  const [localMaxGenerations, setLocalMaxGenerations] = useState<number>(() =>
    typeof window !== 'undefined' && window.innerWidth <= 767 ? 3 : FAN_DEFAULT_GENERATIONS
  );
  const wedgesGroupRef = useRef<SVGGElement | null>(null);
  const hoveredPathIdsRef = useRef<ReadonlySet<string> | null>(null);
  const kinshipPathIdsRef = useRef<ReadonlySet<string> | null>(kinshipPathIds);
  useEffect(() => {
    kinshipPathIdsRef.current = kinshipPathIds;
  }, [kinshipPathIds]);
  const wedgeDomCacheRef = useRef<
    Array<{
      readonly el: SVGElement;
      readonly personId: string | null;
      readonly isLegendDimmed: boolean;
      readonly pathEl: SVGPathElement | null;
      readonly baseStroke: string;
      lit: boolean;
      dimmed: boolean;
    }>
  >([]);

  const syncWedgeDomCache = useCallback((): void => {
    const group = wedgesGroupRef.current;
    if (!group) {
      wedgeDomCacheRef.current = [];
      return;
    }
    const children = group.children;
    const entries: typeof wedgeDomCacheRef.current = [];
    for (let i = 0; i < children.length; i += 1) {
      const el = children[i] as SVGElement | undefined;
      if (!el) {
        continue;
      }
      const personId = el.getAttribute('data-person-id');
      const isLegendDimmed = el.getAttribute('data-legend-dimmed') === 'true';
      const pathEl = el.hasAttribute('data-color-key')
        ? (el.querySelector('path[data-overlay-stroke]') as SVGPathElement | null)
        : null;
      const baseStroke = pathEl?.getAttribute('data-overlay-stroke') ?? '';
      entries.push({
        el,
        personId,
        isLegendDimmed,
        pathEl,
        baseStroke,
        lit: el.classList.contains('is-path-lit'),
        dimmed: el.classList.contains('is-dimmed'),
      });
    }
    wedgeDomCacheRef.current = entries;
  }, []);

  const applyHoverHighlightToDom = useCallback(
    (hoverIds: ReadonlySet<string> | null): void => {
      const entries = wedgeDomCacheRef.current;
      if (entries.length === 0) {
        syncWedgeDomCache();
      }
      const activeEntries = wedgeDomCacheRef.current;
      const activeIds = hoverIds ?? kinshipPathIdsRef.current;
      for (let i = 0; i < activeEntries.length; i += 1) {
        const entry = activeEntries[i];
        if (!entry) {
          continue;
        }
        const nextLit = Boolean(entry.personId && activeIds?.has(entry.personId));
        const nextDimmed =
          entry.isLegendDimmed || Boolean(activeIds && (!entry.personId || !activeIds.has(entry.personId)));
        if (nextLit !== entry.lit) {
          entry.lit = nextLit;
          if (nextLit) {
            entry.el.classList.add('is-path-lit');
          } else {
            entry.el.classList.remove('is-path-lit');
          }
          if (entry.pathEl) {
            entry.pathEl.style.stroke = nextLit ? 'var(--accent-primary)' : entry.baseStroke;
          }
        }
        if (nextDimmed !== entry.dimmed) {
          entry.dimmed = nextDimmed;
          if (nextDimmed) {
            entry.el.classList.add('is-dimmed');
          } else {
            entry.el.classList.remove('is-dimmed');
          }
        }
      }
    },
    [syncWedgeDomCache]
  );

  const handleHoverPathChange = useCallback(
    (ids: ReadonlySet<string> | null): void => {
      if (hoveredPathIdsRef.current === ids) {
        return;
      }
      hoveredPathIdsRef.current = ids;
      applyHoverHighlightToDom(ids);
    },
    [applyHoverHighlightToDom]
  );

  const effectiveMaxGenerations = maxGenerationsProp ?? localMaxGenerations;
  const handleSelectDepth = (depth: number): void => {
    if (onMaxGenerationsChange) {
      onMaxGenerationsChange(depth);
    } else {
      setLocalMaxGenerations(depth);
    }
  };

  const computedFanModel = useMemo(
    () =>
      fanModelProp ??
      buildFanChartModel({
        people,
        kinship,
        focalPersonId,
        maxGenerations: effectiveMaxGenerations,
        layoutMode: layoutModeProp,
      }),
    [fanModelProp, people, kinship, focalPersonId, effectiveMaxGenerations, layoutModeProp]
  );

  useEffect(() => {
    syncWedgeDomCache();
    if (hoveredPathIdsRef.current !== null) {
      applyHoverHighlightToDom(hoveredPathIdsRef.current);
    }
  }, [
    computedFanModel,
    kinshipPathIds,
    dimmedPersonIds,
    colorByPersonId,
    selectedPersonId,
    syncWedgeDomCache,
    applyHoverHighlightToDom,
  ]);

  const focalPerson = computedFanModel.focalPerson;
  if (!focalPerson) {
    return null;
  }

  const { minX, minY, width, height } = computedFanModel.viewBox;
  const depthChoices =
    computedFanModel.layoutMode === 'proportional' ? PROPORTIONAL_DEPTH_CHOICES : AHNENTAFEL_DEPTH_CHOICES;
  const isPanZoomMode = Boolean(viewportRef && stageRef);
  const subtitle = formatFanSubtitle(
    computedFanModel.documentedAncestorCount,
    computedFanModel.populatedDepth
  );

  const svgElement = (
    <svg
      className={cx(fanStyles, isPanZoomMode ? 'fan-chart-svg fan-chart-svg-panzoom' : 'fan-chart-svg')}
      width={isPanZoomMode ? width : undefined}
      height={isPanZoomMode ? height : undefined}
      viewBox={`${minX} ${minY} ${width} ${height}`}
      role="group"
      aria-label={`Fan chart radiating from ${focalPerson.full_name}`}
    >
      <g ref={wedgesGroupRef}>
        {computedFanModel.wedges.map((wedge) => {
          const person = wedge.person;
          const isPathDimmed = Boolean(kinshipPathIds && (!person || !kinshipPathIds.has(person.id)));
          const isLegendDimmed = Boolean(person && dimmedPersonIds?.has(person.id));
          return (
            <FanWedgeItem
              key={wedge.ahnentafel}
              wedge={wedge}
              isSelected={Boolean(person && selectedPersonId === person.id)}
              isLit={Boolean(person && kinshipPathIds?.has(person.id))}
              isDimmed={isPathDimmed || isLegendDimmed}
              isLegendDimmed={isLegendDimmed}
              showLabel={shouldRenderFanWedgeLabel(wedge, currentZoom)}
              showClueBadge={wedge.innerChordPx * currentZoom >= 12}
              colorOverlayItem={person ? (colorByPersonId?.get(person.id) ?? null) : null}
              researchClueBadge={person ? (researchClueByPersonId?.get(person.id) ?? null) : null}
              didDragMoveRef={didDragMoveRef}
              onSelectPerson={onSelectPerson}
              onChangeFocalPerson={onChangeFocalPerson}
              onHoverPathChange={handleHoverPathChange}
            />
          );
        })}
      </g>

      <FanCenterHub
        focalPerson={focalPerson}
        hubColorOverlay={colorByPersonId?.get(focalPerson.id) ?? null}
        hubClueBadge={researchClueByPersonId?.get(focalPerson.id) ?? null}
        hubDimmed={Boolean(dimmedPersonIds?.has(focalPerson.id))}
        didDragMoveRef={didDragMoveRef}
        onSelectPerson={onSelectPerson}
      />
    </svg>
  );

  return (
    <section
      className={cx(fanStyles, 'fan-chart-shell')}
      data-fan-layout={computedFanModel.layoutMode}
      aria-label={`${familyLabel} ancestor fan chart centered on ${focalPerson.full_name}`}
    >
      <div className={cx(fanStyles, 'fan-chart-header')}>
        <div className={cx(fanStyles, 'fan-chart-heading-group')}>
          <h2 className={cx(fanStyles, 'fan-chart-title')}>Ancestors of {focalPerson.full_name}</h2>
          <p className={cx(fanStyles, 'fan-chart-subtitle')}>{subtitle}</p>
        </div>

        <div
          className={cx(fanStyles, 'fan-chart-depth-group')}
          role="group"
          aria-label="Fan chart generations"
        >
          <span className={cx(fanStyles, 'fan-chart-depth-label')}>Rings</span>
          {depthChoices.map((depth) => (
            <button
              key={depth}
              type="button"
              className={cx(
                fanStyles,
                `fan-chart-depth-btn${effectiveMaxGenerations === depth ? ' active' : ''}`
              )}
              aria-pressed={effectiveMaxGenerations === depth}
              onClick={() => {
                handleSelectDepth(depth);
              }}
            >
              {depth}
            </button>
          ))}
        </div>
      </div>

      {legendSlot}

      <div className={cx(fanStyles, 'fan-chart-stage')}>
        {isPanZoomMode ? (
          <div
            ref={viewportRef}
            className={cx(fanStyles, 'fan-chart-viewport')}
            onPointerDown={onViewportPointerDown}
          >
            <div ref={stageRef} className={cx(fanStyles, 'fan-chart-pan-stage')} style={stageStyle}>
              {svgElement}
            </div>
            {viewportOverlay}
          </div>
        ) : (
          svgElement
        )}
      </div>

      <FanFamilyStrip
        spouses={computedFanModel.spouses}
        childrenList={computedFanModel.children}
        onChangeFocalPerson={onChangeFocalPerson}
      />

      <p className={cx(fanStyles, 'fan-chart-hint')}>
        Select any ancestor to inspect details, then choose Center fan here in the details drawer.
      </p>
    </section>
  );
};
