import type { Place } from '@kinloom/core';
import type React from 'react';
import { useEffect, useMemo, useState } from 'react';
import {
  computeCenterLabelPlacement,
  computeEdgeBadgeLayouts,
  computeSurveyLabelLayout,
  projectAdaptiveSurveyPlaces,
  type SurveyBox,
} from '../../lib/surveyMapLayout.js';
import { formatCountWithUnit } from '../../lib/timeFormatting.js';

export type ProjectedSurveyMarker = ReturnType<typeof projectAdaptiveSurveyPlaces>['inBoundsMarkers'][number];
export type ProjectedEdgeIndicator = ReturnType<typeof projectAdaptiveSurveyPlaces>['edgeIndicators'][number];
export type EdgeBadgeLayout = ReturnType<typeof computeEdgeBadgeLayouts>[number];
export type CenterLabelPlacement = ReturnType<typeof computeCenterLabelPlacement>;
export type SurveyLabelPlacement =
  ReturnType<typeof computeSurveyLabelLayout> extends ReadonlyMap<string, infer V> ? V : never;

const MIN_SVG_HIT_RADIUS = 12; // 24x24px WCAG 2.2 AA minimum target size on desktop
const MOBILE_SVG_HIT_RADIUS = 26; // >= 44x44px target when 360 viewBox renders at 313-328px CSS width
const MIN_INTERACTIVE_PIN_SEPARATION = MIN_SVG_HIT_RADIUS * 2 + 8; // >= 24px target + >= 8px spacing
export const SURVEY_NBSP = '\u00A0';

export function estimateInitialSurveyWidth(compact: boolean): number {
  if (compact || typeof window === 'undefined') {
    return 0;
  }
  const vw = window.innerWidth;
  if (vw <= 0) {
    return 0;
  }
  return vw <= 768 ? Math.max(280, vw - 32) : Math.min(1048, Math.max(480, vw - 52));
}

export function useSurveyMapDimensions(
  wrapRef: React.RefObject<HTMLDivElement | null>,
  compact: boolean
): { isNarrow: boolean; measuredWidth: number } {
  const [isNarrow, setIsNarrow] = useState<boolean>(
    () => typeof window !== 'undefined' && window.innerWidth <= 480
  );
  const [measuredWidth, setMeasuredWidth] = useState<number>(() => estimateInitialSurveyWidth(compact));

  useEffect(() => {
    if (compact || typeof window === 'undefined') {
      return undefined;
    }
    const el = wrapRef.current;
    const applyWidth = (width: number): void => {
      if (width > 0) {
        setIsNarrow(width <= 480);
        setMeasuredWidth(width);
      } else if (window.innerWidth > 0) {
        setIsNarrow(window.innerWidth <= 480);
        setMeasuredWidth(estimateInitialSurveyWidth(false));
      }
    };
    if (typeof ResizeObserver === 'undefined' || !el) {
      const update = (): void => {
        applyWidth(el ? el.getBoundingClientRect().width : 0);
      };
      update();
      window.addEventListener('resize', update);
      return (): void => {
        window.removeEventListener('resize', update);
      };
    }
    const observer = new ResizeObserver((entries) => {
      const observedWidth = entries[0]?.contentRect?.width ?? 0;
      applyWidth(observedWidth);
    });
    observer.observe(el);
    return (): void => {
      observer.disconnect();
    };
  }, [wrapRef, compact]);

  return { isNarrow, measuredWidth };
}

export interface SurveyGeometryMetrics {
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly cy: number;
  readonly usableH: number;
  readonly nominalMaxRadiusMiles: number;
  readonly highlightRadiusMiles: number;
  readonly neighborFontSize: number;
  readonly edgeBadgeFontSize: number;
  readonly centerFontSize: number;
  readonly scaleBarFontSize: number;
  readonly compassFontSize: number;
  readonly hitRadius: number;
  readonly pinSeparation: number;
  readonly scaleMiles: number;
  readonly compassBox: SurveyBox;
}

export function computeSurveyGeometryMetrics(params: {
  compact: boolean;
  isNarrow: boolean;
  measuredWidth: number;
  scopeMode: 'exact' | 'radius15' | 'county';
}): SurveyGeometryMetrics {
  const { compact, isNarrow, measuredWidth, scopeMode } = params;
  const width = compact ? 280 : isNarrow ? 360 : 720;
  const height = compact ? 116 : isNarrow ? 190 : 200;
  const nominalMaxRadiusMiles = scopeMode === 'county' ? 65 : scopeMode === 'exact' ? 28 : 42;
  const highlightRadiusMiles = scopeMode === 'county' ? 35 : 15;
  const svgScale = !compact && measuredWidth > 0 ? measuredWidth / width : 1;
  const ensureMinCssPx = (nominalSvgPx: number, minCssPx: number): number =>
    svgScale > 0 ? Number(Math.max(nominalSvgPx, minCssPx / svgScale).toFixed(2)) : nominalSvgPx;
  const hitRadius =
    !compact && isNarrow
      ? Math.ceil(Math.max(MOBILE_SVG_HIT_RADIUS, 23 / Math.max(0.5, svgScale)))
      : MIN_SVG_HIT_RADIUS;

  return {
    width,
    height,
    cx: width / 2,
    cy: height / 2,
    usableH: height - 20,
    nominalMaxRadiusMiles,
    highlightRadiusMiles,
    neighborFontSize: compact ? 10.5 : ensureMinCssPx(11.5, 12.4),
    edgeBadgeFontSize: compact ? 9.5 : ensureMinCssPx(11.5, 12.4),
    centerFontSize: compact ? 11.5 : ensureMinCssPx(isNarrow ? 12.5 : 13, 13.2),
    scaleBarFontSize: ensureMinCssPx(9.5, 12.3),
    compassFontSize: ensureMinCssPx(8.5, 12.2),
    hitRadius,
    pinSeparation: !compact && isNarrow ? hitRadius * 2 + 4 : MIN_INTERACTIVE_PIN_SEPARATION,
    scaleMiles: scopeMode === 'county' ? 25 : 15,
    compassBox: { x1: width - 34, x2: width - 2, y1: 2, y2: 34 },
  };
}

export function selectInteractiveMarkerIds(
  markers: readonly ProjectedSurveyMarker[],
  pinSeparation: number
): Set<string> {
  const selected = new Set<string>();
  if (!(pinSeparation > 0)) {
    for (const m of markers) {
      selected.add(m.place.id);
    }
    return selected;
  }

  const cellSize = pinSeparation;
  const grid = new Map<number, Map<number, Array<{ readonly x: number; readonly y: number }>>>();

  for (const m of markers) {
    const cx = Math.floor(m.x / cellSize);
    const cy = Math.floor(m.y / cellSize);
    let tooClose = false;
    for (let ny = cy - 1; ny <= cy + 1 && !tooClose; ny += 1) {
      const row = grid.get(ny);
      if (!row) {
        continue;
      }
      for (let nx = cx - 1; nx <= cx + 1 && !tooClose; nx += 1) {
        const bucket = row.get(nx);
        if (!bucket) {
          continue;
        }
        for (const pt of bucket) {
          if (Math.hypot(pt.x - m.x, pt.y - m.y) < pinSeparation) {
            tooClose = true;
            break;
          }
        }
      }
    }
    if (!tooClose) {
      selected.add(m.place.id);
      let row = grid.get(cy);
      if (!row) {
        row = new Map<number, Array<{ readonly x: number; readonly y: number }>>();
        grid.set(cy, row);
      }
      const bucket = row.get(cx);
      if (bucket) {
        bucket.push({ x: m.x, y: m.y });
      } else {
        row.set(cx, [{ x: m.x, y: m.y }]);
      }
    }
  }
  return selected;
}

export function buildNearbySurveyLinks(params: {
  markers: readonly ProjectedSurveyMarker[];
  edgeIndicators: readonly ProjectedEdgeIndicator[];
  interactiveMarkerIds: ReadonlySet<string>;
  labelPlacement: ReadonlyMap<string, SurveyLabelPlacement>;
  placedEdgeIds: ReadonlySet<string>;
}): Array<{ readonly place: Place; readonly distanceMiles: number }> {
  const { markers, edgeIndicators, interactiveMarkerIds, labelPlacement, placedEdgeIds } = params;
  const items: { readonly place: Place; readonly distanceMiles: number }[] = [];
  const seen = new Set<string>();
  for (const m of markers) {
    if (interactiveMarkerIds.has(m.place.id) && labelPlacement.has(m.place.id)) {
      continue;
    }
    if (!seen.has(m.place.id)) {
      seen.add(m.place.id);
      items.push({ place: m.place, distanceMiles: m.distanceMiles });
    }
  }
  for (const ind of edgeIndicators) {
    if (placedEdgeIds.has(ind.place.id) || seen.has(ind.place.id)) {
      continue;
    }
    seen.add(ind.place.id);
    items.push({ place: ind.place, distanceMiles: ind.distanceMiles });
  }
  return items.slice(0, 6);
}

export function formatSurveyScopeLabel(params: {
  scopeMode: 'exact' | 'radius15' | 'county';
  insideCount: number;
  totalNeighborCount: number;
  didAutoScale: boolean;
  effectiveMaxRadiusMiles: number;
}): string {
  const { scopeMode, insideCount, totalNeighborCount, didAutoScale, effectiveMaxRadiusMiles } = params;
  const scaleSuffix = didAutoScale ? ` · scaled to ${effectiveMaxRadiusMiles}${SURVEY_NBSP}mi` : '';
  if (scopeMode === 'exact') {
    return `Exact parcel/town${scaleSuffix}`;
  }
  if (scopeMode === 'county') {
    return `County corridor · ${formatCountWithUnit(totalNeighborCount, 'neighbor')}${scaleSuffix}`;
  }
  return `15-mi radius · ${insideCount}${SURVEY_NBSP}inside${scaleSuffix}`;
}

export function useSurveyMapLayout(params: {
  center: Place;
  allPlaces: Place[];
  scopeMode: 'exact' | 'radius15' | 'county';
  compact: boolean;
  isNarrow: boolean;
  measuredWidth: number;
  excludeIds?: Set<string> | undefined;
}) {
  const { center, allPlaces, scopeMode, compact, isNarrow, measuredWidth, excludeIds } = params;
  return useMemo(() => {
    const metrics = computeSurveyGeometryMetrics({ compact, isNarrow, measuredWidth, scopeMode });
    const projection = projectAdaptiveSurveyPlaces({
      center,
      allPlaces,
      width: metrics.width,
      height: metrics.height,
      maxRadiusMiles: metrics.nominalMaxRadiusMiles,
      highlightRadiusMiles: metrics.highlightRadiusMiles,
      limit: compact ? 6 : 12,
      maxEdgeIndicators: compact ? 2 : 4,
      excludeIds,
    });
    const markers = projection.inBoundsMarkers;
    const edgeIndicators = projection.edgeIndicators;
    const effectiveMaxRadiusMiles = projection.effectiveMaxRadiusMiles;
    const radiusPx = Math.min(
      metrics.usableH * 0.44,
      (metrics.highlightRadiusMiles / Math.max(1, effectiveMaxRadiusMiles)) * (metrics.usableH / 2)
    );
    const scaleBarPx = Math.max(
      28,
      Math.min(
        96,
        Math.round((metrics.scaleMiles / Math.max(1, effectiveMaxRadiusMiles)) * (metrics.usableH / 2))
      )
    );
    const scaleBarBox: SurveyBox | undefined = compact
      ? undefined
      : {
          x1: 6,
          x2: Math.min(metrics.width - 8, 10 + scaleBarPx + 54),
          y1: metrics.height - 26,
          y2: metrics.height - 2,
        };
    const exclusionBoxes: SurveyBox[] = [
      { x1: metrics.cx - 14, x2: metrics.cx + 14, y1: metrics.cy - 14, y2: metrics.cy + 14 },
      ...(scaleBarBox ? [scaleBarBox] : []),
      ...markers.map((m) => ({ x1: m.x - 10, x2: m.x + 10, y1: m.y - 10, y2: m.y + 10 })),
    ];
    const edgeBadgeLayouts = computeEdgeBadgeLayouts({
      edgeIndicators,
      width: metrics.width,
      height: metrics.height,
      fontSize: metrics.edgeBadgeFontSize,
      compassBox: metrics.compassBox,
      exclusionBoxes,
    });
    const edgeBadgeBoxes = edgeBadgeLayouts.map((b) => b.box);
    const centerPlacement = computeCenterLabelPlacement({
      centerName: center.name,
      markers,
      edgeBadgeBoxes,
      compassBox: metrics.compassBox,
      cx: metrics.cx,
      cy: metrics.cy,
      width: metrics.width,
      height: metrics.height,
      compact,
      isNarrow,
      scopeMode,
      radiusPx,
      fontSize: metrics.centerFontSize,
    });
    const labelPlacement = computeSurveyLabelLayout({
      markers,
      centerPlacement,
      edgeBadgeBoxes,
      compassBox: metrics.compassBox,
      scaleBarBox,
      cx: metrics.cx,
      cy: metrics.cy,
      width: metrics.width,
      height: metrics.height,
      compact,
      isNarrow,
      scopeMode,
      radiusPx,
      fontSize: metrics.neighborFontSize,
    });
    const interactiveMarkerIds = selectInteractiveMarkerIds(markers, metrics.pinSeparation);
    const placedEdgeIds = new Set(edgeBadgeLayouts.map((b) => b.indicator.place.id));
    const nearbyLinks = buildNearbySurveyLinks({
      markers,
      edgeIndicators,
      interactiveMarkerIds,
      labelPlacement,
      placedEdgeIds,
    });
    const insideCount = markers.filter((m) => m.inRadius).length;
    const totalNeighborCount = markers.length + edgeIndicators.length;
    const scopeLabel = formatSurveyScopeLabel({
      scopeMode,
      insideCount,
      totalNeighborCount,
      didAutoScale: projection.didAutoScale,
      effectiveMaxRadiusMiles,
    });
    return {
      metrics,
      markers,
      edgeBadgeLayouts,
      radiusPx,
      scaleBarPx,
      centerPlacement,
      labelPlacement,
      interactiveMarkerIds,
      nearbyLinks,
      totalNeighborCount,
      scopeLabel,
    };
  }, [center, allPlaces, scopeMode, compact, isNarrow, measuredWidth, excludeIds]);
}
