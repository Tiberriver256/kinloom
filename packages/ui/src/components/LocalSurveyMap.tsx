import type { Place } from '@kinloom/core';
import type React from 'react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useHorizontalScrollFade } from '../hooks/useHorizontalScrollFade.js';
import { cx as cls, joinClasses } from '../lib/cx.js';
import {
  abbreviateSurveyLabel,
  computeCenterLabelPlacement,
  computeEdgeBadgeLayouts,
  computeSurveyLabelLayout,
  projectAdaptiveSurveyPlaces,
  type SurveyBox,
} from '../lib/surveyMapLayout.js';
import { formatCountWithUnit, formatGeographicCoordinates } from '../lib/timeFormatting.js';
import surveyMapStyles from './LocalSurveyMap.module.css';

export interface LocalSurveyMapProps {
  center: Place;
  allPlaces: Place[];
  scopeMode?: 'exact' | 'radius15' | 'county';
  compact?: boolean;
  excludeIds?: Set<string>;
}

const MIN_SVG_HIT_RADIUS = 12; // 24x24px WCAG 2.2 AA minimum target size on desktop
const MOBILE_SVG_HIT_RADIUS = 26; // >= 44x44px target when 360 viewBox renders at 313-328px CSS width
const MIN_INTERACTIVE_PIN_SEPARATION = MIN_SVG_HIT_RADIUS * 2 + 8; // >= 24px target + >= 8px spacing
const NBSP = '\u00A0';

function estimateInitialSurveyWidth(compact: boolean): number {
  if (compact || typeof window === 'undefined') {
    return 0;
  }
  const vw = window.innerWidth;
  if (vw <= 0) {
    return 0;
  }
  return vw <= 768 ? Math.max(280, vw - 32) : Math.min(1048, Math.max(480, vw - 52));
}

const LocalSurveyMapComponent: React.FC<LocalSurveyMapProps> = ({
  center,
  allPlaces,
  scopeMode = 'radius15',
  compact = false,
  excludeIds,
}) => {
  const navigate = useNavigate();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [isNarrow, setIsNarrow] = useState<boolean>(
    () => typeof window !== 'undefined' && window.innerWidth <= 480
  );
  const [measuredWidth, setMeasuredWidth] = useState<number>(() => estimateInitialSurveyWidth(compact));

  useEffect(() => {
    if (compact || typeof window === 'undefined') {
      return undefined;
    }
    const el = wrapRef.current;
    const update = (): void => {
      const rectWidth = el ? el.getBoundingClientRect().width : 0;
      if (rectWidth > 0) {
        setIsNarrow(rectWidth <= 480);
        setMeasuredWidth(rectWidth);
      } else if (window.innerWidth > 0) {
        setIsNarrow(window.innerWidth <= 480);
        setMeasuredWidth(estimateInitialSurveyWidth(false));
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined' || !el) {
      window.addEventListener('resize', update);
      return (): void => {
        window.removeEventListener('resize', update);
      };
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return (): void => {
      observer.disconnect();
    };
  }, [compact]);

  const width = compact ? 280 : isNarrow ? 360 : 720;
  const height = compact ? 116 : isNarrow ? 190 : 200;
  let nominalMaxRadiusMiles = 42;
  if (scopeMode === 'county') {
    nominalMaxRadiusMiles = 65;
  } else if (scopeMode === 'exact') {
    nominalMaxRadiusMiles = 28;
  }
  const highlightRadiusMiles = scopeMode === 'county' ? 35 : 15;

  const projection = useMemo(
    () =>
      projectAdaptiveSurveyPlaces({
        center,
        allPlaces,
        width,
        height,
        maxRadiusMiles: nominalMaxRadiusMiles,
        highlightRadiusMiles,
        limit: compact ? 6 : 12,
        maxEdgeIndicators: compact ? 2 : 4,
        excludeIds,
      }),
    [center, allPlaces, width, height, nominalMaxRadiusMiles, highlightRadiusMiles, compact, excludeIds]
  );

  const markers = projection.inBoundsMarkers;
  const edgeIndicators = projection.edgeIndicators;
  const effectiveMaxRadiusMiles = projection.effectiveMaxRadiusMiles;

  const cx = width / 2;
  const cy = height / 2;
  const usableH = height - 20;
  const radiusPx = Math.min(
    usableH * 0.44,
    (highlightRadiusMiles / Math.max(1, effectiveMaxRadiusMiles)) * (usableH / 2)
  );

  const compassBox = useMemo<SurveyBox>(() => ({ x1: width - 34, x2: width - 2, y1: 2, y2: 34 }), [width]);

  const svgScale = !compact && measuredWidth > 0 ? measuredWidth / width : 1;
  const ensureMinCssPx = (nominalSvgPx: number, minCssPx: number): number =>
    svgScale > 0 ? Number(Math.max(nominalSvgPx, minCssPx / svgScale).toFixed(2)) : nominalSvgPx;

  const neighborFontSize = compact ? 10.5 : ensureMinCssPx(11.5, 12.4);
  const edgeBadgeFontSize = compact ? 9.5 : ensureMinCssPx(11.5, 12.4);
  const centerFontSize = compact ? 11.5 : ensureMinCssPx(isNarrow ? 12.5 : 13, 13.2);
  const scaleBarFontSize = ensureMinCssPx(9.5, 12.3);
  const compassFontSize = ensureMinCssPx(8.5, 12.2);
  const hitRadius =
    !compact && isNarrow
      ? Math.ceil(Math.max(MOBILE_SVG_HIT_RADIUS, 23 / Math.max(0.5, svgScale)))
      : MIN_SVG_HIT_RADIUS;
  const pinSeparation = !compact && isNarrow ? hitRadius * 2 + 4 : MIN_INTERACTIVE_PIN_SEPARATION;

  const scaleMiles = scopeMode === 'county' ? 25 : 15;
  const scaleBarPx = Math.max(
    28,
    Math.min(96, Math.round((scaleMiles / Math.max(1, effectiveMaxRadiusMiles)) * (usableH / 2)))
  );
  const scaleBarBox = useMemo<SurveyBox | undefined>(
    () =>
      compact
        ? undefined
        : {
            x1: 6,
            x2: Math.min(width - 8, 10 + scaleBarPx + 54),
            y1: height - 26,
            y2: height - 2,
          },
    [compact, width, height, scaleBarPx]
  );

  const edgeBadgeExclusionBoxes = useMemo<SurveyBox[]>(() => {
    const boxes: SurveyBox[] = [{ x1: cx - 14, x2: cx + 14, y1: cy - 14, y2: cy + 14 }];
    if (scaleBarBox) {
      boxes.push(scaleBarBox);
    }
    for (const m of markers) {
      boxes.push({ x1: m.x - 10, x2: m.x + 10, y1: m.y - 10, y2: m.y + 10 });
    }
    return boxes;
  }, [cx, cy, markers, scaleBarBox]);

  const edgeBadgeLayouts = useMemo(
    () =>
      computeEdgeBadgeLayouts({
        edgeIndicators,
        width,
        height,
        fontSize: edgeBadgeFontSize,
        compassBox,
        exclusionBoxes: edgeBadgeExclusionBoxes,
      }),
    [edgeIndicators, width, height, edgeBadgeFontSize, compassBox, edgeBadgeExclusionBoxes]
  );

  const edgeBadgeBoxes = useMemo(() => edgeBadgeLayouts.map((b) => b.box), [edgeBadgeLayouts]);

  const centerPlacement = useMemo(
    () =>
      computeCenterLabelPlacement({
        centerName: center.name,
        markers,
        edgeBadgeBoxes,
        compassBox,
        cx,
        cy,
        width,
        height,
        compact,
        isNarrow,
        scopeMode,
        radiusPx,
        fontSize: centerFontSize,
      }),
    [
      center.name,
      markers,
      edgeBadgeBoxes,
      compassBox,
      cx,
      cy,
      width,
      height,
      compact,
      isNarrow,
      scopeMode,
      radiusPx,
      centerFontSize,
    ]
  );

  const labelPlacement = useMemo(
    () =>
      computeSurveyLabelLayout({
        markers,
        centerPlacement,
        edgeBadgeBoxes,
        compassBox,
        scaleBarBox,
        cx,
        cy,
        width,
        height,
        compact,
        isNarrow,
        scopeMode,
        radiusPx,
        fontSize: neighborFontSize,
      }),
    [
      markers,
      centerPlacement,
      edgeBadgeBoxes,
      compassBox,
      scaleBarBox,
      cx,
      cy,
      width,
      height,
      compact,
      isNarrow,
      scopeMode,
      radiusPx,
      neighborFontSize,
    ]
  );

  const interactiveMarkerIds = useMemo(() => {
    const selected = new Set<string>();
    const acceptedPoints: { readonly x: number; readonly y: number }[] = [];
    for (const m of markers) {
      const tooClose = acceptedPoints.some((pt) => Math.hypot(pt.x - m.x, pt.y - m.y) < pinSeparation);
      if (!tooClose) {
        selected.add(m.place.id);
        acceptedPoints.push({ x: m.x, y: m.y });
      }
    }
    return selected;
  }, [markers, pinSeparation]);

  const insideCount = markers.filter((m) => m.inRadius).length;
  const totalNeighborCount = markers.length + edgeIndicators.length;
  const scaleSuffix = projection.didAutoScale ? ` · scaled to ${effectiveMaxRadiusMiles}${NBSP}mi` : '';
  const coordsLabel = formatGeographicCoordinates(center.lat, center.lng, 'dms');

  let scopeLabel = `15-mi radius · ${insideCount}${NBSP}inside${scaleSuffix}`;
  if (scopeMode === 'exact') {
    scopeLabel = `Exact parcel/town${scaleSuffix}`;
  } else if (scopeMode === 'county') {
    scopeLabel = `County corridor · ${formatCountWithUnit(totalNeighborCount, 'neighbor')}${scaleSuffix}`;
  }

  const placedEdgeIds = useMemo(
    () => new Set(edgeBadgeLayouts.map((b) => b.indicator.place.id)),
    [edgeBadgeLayouts]
  );

  const nearbyLinks = useMemo(() => {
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
      if (placedEdgeIds.has(ind.place.id)) {
        continue;
      }
      if (!seen.has(ind.place.id)) {
        seen.add(ind.place.id);
        items.push({ place: ind.place, distanceMiles: ind.distanceMiles });
      }
    }
    return items.slice(0, 6);
  }, [markers, edgeIndicators, interactiveMarkerIds, labelPlacement, placedEdgeIds]);

  const nearbyStripRef = useRef<HTMLElement | null>(null);
  const nearbyStripKey = `${center.id}:${scopeMode}:${nearbyLinks.length}`;
  useHorizontalScrollFade(nearbyStripRef, nearbyStripKey);

  useEffect(() => {
    if (nearbyStripRef.current && nearbyStripKey) {
      nearbyStripRef.current.scrollLeft = 0;
    }
  }, [nearbyStripKey]);

  return (
    <div ref={wrapRef} className={cls(surveyMapStyles, 'local-survey-wrap')}>
      <svg
        className={joinClasses('local-survey-svg', cls(surveyMapStyles, 'local-survey-svg'))}
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        role="group"
        aria-label={
          totalNeighborCount > 0
            ? `Survey map centered on ${center.full_name} with ${totalNeighborCount} nearby archived ${totalNeighborCount === 1 ? 'place' : 'places'}`
            : `Survey map centered on ${center.full_name}`
        }
      >
        {Array.from({ length: compact || isNarrow ? 3 : 5 }).map((_, i) => {
          const x = ((i + 1) / (compact || isNarrow ? 4 : 6)) * width;
          return (
            <line
              key={`vx-${x}`}
              x1={x}
              y1={0}
              x2={x}
              y2={height}
              stroke="var(--surface-muted)"
              strokeWidth="1"
            />
          );
        })}
        {Array.from({ length: compact ? 2 : 3 }).map((_, i) => {
          const y = ((i + 1) / (compact ? 3 : 4)) * height;
          return (
            <line
              key={`hz-${y}`}
              x1={0}
              y1={y}
              x2={width}
              y2={y}
              stroke="var(--surface-muted)"
              strokeWidth="1"
            />
          );
        })}

        <line x1={cx} y1={0} x2={cx} y2={height} stroke="var(--border-decorative)" strokeDasharray="3 3" />
        <line x1={0} y1={cy} x2={width} y2={cy} stroke="var(--border-decorative)" strokeDasharray="3 3" />

        {scopeMode === 'county' && (
          <rect
            x={cx - radiusPx * 1.45}
            y={cy - radiusPx}
            width={radiusPx * 2.9}
            height={radiusPx * 2}
            fill="var(--surface-survey-ring-fill)"
            stroke="var(--accent-secondary)"
            strokeWidth="1.4"
            strokeDasharray="6 4"
          />
        )}
        {scopeMode === 'radius15' && (
          <circle
            cx={cx}
            cy={cy}
            r={radiusPx}
            fill="var(--surface-survey-ring-fill)"
            stroke="var(--accent-secondary)"
            strokeWidth="1.4"
            strokeDasharray="5 3"
          />
        )}

        <g pointerEvents="none">
          {markers.map((m) => (
            <line
              key={`spoke-${m.place.id}`}
              x1={cx}
              y1={cy}
              x2={m.x}
              y2={m.y}
              stroke={m.inRadius ? 'var(--accent-primary)' : 'var(--border-control)'}
              strokeWidth={m.inRadius ? 1.1 : 0.75}
              strokeDasharray="2 3"
              opacity={0.7}
            />
          ))}
        </g>

        {markers.map((m) => {
          const lbl = labelPlacement.get(m.place.id);
          const isInteractive = interactiveMarkerIds.has(m.place.id);
          if (!isInteractive) {
            return (
              <g key={m.place.id} pointerEvents="none">
                <circle
                  cx={m.x}
                  cy={m.y}
                  r={compact ? 3.2 : 4.5}
                  fill={m.inRadius ? 'var(--accent-secondary)' : 'var(--surface-card)'}
                  stroke={m.inRadius ? 'var(--surface-card)' : 'var(--text-secondary)'}
                  strokeWidth="1.2"
                />
                {!compact && lbl && (
                  <text
                    className={joinClasses('survey-neighbor-label', cls(surveyMapStyles, 'survey-halo-text'))}
                    x={lbl.lx}
                    y={lbl.ly}
                    textAnchor={lbl.anchor}
                    fontSize={neighborFontSize}
                    fontFamily="var(--font-ui)"
                    fill={m.inRadius ? 'var(--surface-header)' : 'var(--text-secondary)'}
                    paintOrder="stroke fill"
                    stroke="var(--surface-canvas)"
                    strokeWidth="4"
                    strokeLinejoin="round"
                  >
                    {lbl.text}
                  </text>
                )}
              </g>
            );
          }
          return (
            <g
              key={m.place.id}
              role="button"
              className={joinClasses('survey-neighbor-pin', cls(surveyMapStyles, 'survey-interactive-pin'))}
              tabIndex={0}
              aria-label={`${m.place.full_name}, ${m.distanceMiles === 1 ? '1 mile' : `${m.distanceMiles} miles`} away`}
              onClick={() => {
                void navigate(`/place/${m.place.slug}`);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  void navigate(`/place/${m.place.slug}`);
                }
              }}
            >
              <title>{`${m.place.full_name} (${m.distanceMiles}${NBSP}mi) — Open Place Profile`}</title>
              <circle className={'survey-pin-hit-area'} cx={m.x} cy={m.y} r={hitRadius} fill="transparent" />
              {!compact && lbl?.leader && (
                <line
                  className={'survey-label-leader'}
                  x1={lbl.leader.x1}
                  y1={lbl.leader.y1}
                  x2={lbl.leader.x2}
                  y2={lbl.leader.y2}
                  stroke="var(--border-control)"
                  strokeWidth="0.8"
                  opacity={0.85}
                />
              )}
              <circle
                cx={m.x}
                cy={m.y}
                r={compact ? 3.2 : 4.5}
                fill={m.inRadius ? 'var(--accent-secondary)' : 'var(--surface-card)'}
                stroke={m.inRadius ? 'var(--surface-card)' : 'var(--text-secondary)'}
                strokeWidth="1.2"
              />
              {!compact && lbl && (
                <text
                  className={joinClasses('survey-neighbor-label', cls(surveyMapStyles, 'survey-halo-text'))}
                  x={lbl.lx}
                  y={lbl.ly}
                  textAnchor={lbl.anchor}
                  fontSize={neighborFontSize}
                  fontFamily="var(--font-ui)"
                  fill={m.inRadius ? 'var(--surface-header)' : 'var(--text-secondary)'}
                  paintOrder="stroke fill"
                  stroke="var(--surface-canvas)"
                  strokeWidth="4"
                  strokeLinejoin="round"
                >
                  {lbl.text}
                </text>
              )}
            </g>
          );
        })}

        {edgeBadgeLayouts.map((badge) => {
          const hitPadY = Math.max(0, (hitRadius * 2 - badge.rectH) / 2);
          return (
            <g
              key={`edge-${badge.indicator.place.id}`}
              role="button"
              className={joinClasses('survey-edge-badge', cls(surveyMapStyles, 'survey-interactive-pin'))}
              tabIndex={0}
              aria-label={`${badge.indicator.place.full_name}, ${badge.indicator.distanceMiles === 1 ? '1 mile' : `${badge.indicator.distanceMiles} miles`} ${badge.indicator.cardinal}`}
              onClick={() => {
                void navigate(`/place/${badge.indicator.place.slug}`);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  void navigate(`/place/${badge.indicator.place.slug}`);
                }
              }}
            >
              <title>{`${badge.indicator.place.full_name} (${badge.indicator.distanceMiles}${NBSP}mi ${badge.indicator.cardinal}) — Open Place Profile`}</title>
              {hitPadY > 0 && (
                <rect
                  x={badge.rectX}
                  y={Math.max(0, badge.rectY - hitPadY)}
                  width={Math.max(hitRadius * 2, badge.rectW)}
                  height={badge.rectH + hitPadY * 2}
                  fill="transparent"
                />
              )}
              <rect
                x={badge.rectX}
                y={badge.rectY}
                width={badge.rectW}
                height={badge.rectH}
                rx={4}
                fill="var(--surface-card)"
                stroke="var(--border-control)"
                strokeWidth="1"
              />
              <text
                className={cls(surveyMapStyles, 'survey-badge-text')}
                x={badge.textX}
                y={badge.textY}
                textAnchor="middle"
                fontSize={edgeBadgeFontSize}
                fontFamily="var(--font-ui)"
                fill="var(--surface-header)"
              >
                {badge.text}
              </text>
            </g>
          );
        })}

        <circle
          cx={cx}
          cy={cy}
          r={compact ? 5 : 6.5}
          fill="var(--accent-primary)"
          stroke="var(--surface-card)"
          strokeWidth="1.8"
        />
        <text
          className={joinClasses('local-survey-center-label', cls(surveyMapStyles, 'survey-halo-text'))}
          x={centerPlacement.x}
          y={centerPlacement.titleY}
          textAnchor={centerPlacement.anchor}
          fontSize={centerFontSize}
          fontWeight="700"
          fontFamily="var(--font-ui)"
          fill="var(--surface-header)"
          paintOrder="stroke fill"
          stroke="var(--surface-canvas)"
          strokeWidth="4"
          strokeLinejoin="round"
        >
          {abbreviateSurveyLabel(center.name)}
        </text>

        {!compact && (
          <g className={'survey-scale-bar'} transform={`translate(10, ${height - 11})`} pointerEvents="none">
            <line x1={0} y1={0} x2={scaleBarPx} y2={0} stroke="var(--text-secondary)" strokeWidth="1.2" />
            <line x1={0} y1={-3} x2={0} y2={2} stroke="var(--text-secondary)" strokeWidth="1.2" />
            <line
              x1={scaleBarPx}
              y1={-3}
              x2={scaleBarPx}
              y2={2}
              stroke="var(--text-secondary)"
              strokeWidth="1.2"
            />
            <text
              className={cls(surveyMapStyles, 'survey-halo-text')}
              x={scaleBarPx + 5}
              y={3}
              fontSize={scaleBarFontSize}
              fontFamily="var(--font-mono)"
              fill="var(--text-secondary)"
              paintOrder="stroke fill"
              stroke="var(--surface-canvas)"
              strokeWidth="3.5"
              strokeLinejoin="round"
            >
              {`${scaleMiles}${NBSP}mi`}
            </text>
          </g>
        )}

        {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative SVG compass rose */}
        <g transform={`translate(${width - 18}, 14)`} aria-hidden="true" pointerEvents="none">
          <path d="M 0 -7 L 3 2 L 0 0 L -3 2 Z" fill="var(--surface-header)" />
          <text
            className={cls(surveyMapStyles, 'survey-halo-text')}
            x="0"
            y={Math.round(compassFontSize * 0.92) + 5}
            textAnchor="middle"
            fontSize={compassFontSize}
            fontWeight="700"
            fontFamily="var(--font-mono)"
            fill="var(--surface-header)"
            paintOrder="stroke fill"
            stroke="var(--surface-canvas)"
            strokeWidth="3"
            strokeLinejoin="round"
          >
            N
          </text>
        </g>
      </svg>

      <div className={cls(surveyMapStyles, 'local-survey-caption')}>
        <span>{scopeLabel}</span>
        {!compact && (
          <span
            className={cls(surveyMapStyles, 'local-survey-coords')}
            title="Geographic coordinates"
            translate="no"
          >
            {coordsLabel}
          </span>
        )}
      </div>

      {!compact && nearbyLinks.length > 0 && (
        <nav
          ref={nearbyStripRef}
          className={cls(surveyMapStyles, 'local-survey-nearby-strip')}
          aria-label={`Nearby places around ${center.name}`}
        >
          <span className={cls(surveyMapStyles, 'local-survey-nearby-label')}>Nearby:</span>
          {nearbyLinks.map((m) => (
            <Link
              key={m.place.id}
              to={`/place/${m.place.slug}`}
              className={cls(surveyMapStyles, 'local-survey-nearby-link')}
            >
              {m.place.name} ({m.distanceMiles}
              {NBSP}mi)
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
};

export const LocalSurveyMap = memo(LocalSurveyMapComponent);
LocalSurveyMap.displayName = 'LocalSurveyMap';
