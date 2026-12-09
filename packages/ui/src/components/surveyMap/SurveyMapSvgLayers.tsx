import type React from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx as cls, joinClasses } from '../../lib/cx.js';
import { abbreviateSurveyLabel } from '../../lib/surveyMapLayout.js';
import surveyMapStyles from '../LocalSurveyMap.module.css';
import {
  type CenterLabelPlacement,
  type EdgeBadgeLayout,
  type ProjectedSurveyMarker,
  SURVEY_NBSP,
  type SurveyLabelPlacement,
} from './surveyMapHelpers.js';

export const SurveyGridAndRings: React.FC<{
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly cy: number;
  readonly compact: boolean;
  readonly isNarrow: boolean;
  readonly scopeMode: 'exact' | 'radius15' | 'county';
  readonly radiusPx: number;
  readonly markers: readonly ProjectedSurveyMarker[];
}> = ({ width, height, cx, cy, compact, isNarrow, scopeMode, radiusPx, markers }) => {
  const vCount = compact || isNarrow ? 3 : 5;
  const hCount = compact ? 2 : 3;
  const vLines = Array.from({ length: vCount }, (_, i) => ((i + 1) / (vCount + 1)) * width);
  const hLines = Array.from({ length: hCount }, (_, i) => ((i + 1) / (hCount + 1)) * height);

  return (
    <>
      {vLines.map((x) => (
        <line
          key={`vx-${x}`}
          x1={x}
          y1={0}
          x2={x}
          y2={height}
          stroke="var(--surface-muted)"
          strokeWidth="1"
        />
      ))}
      {hLines.map((y) => (
        <line key={`hz-${y}`} x1={0} y1={y} x2={width} y2={y} stroke="var(--surface-muted)" strokeWidth="1" />
      ))}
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
    </>
  );
};

export const SurveyNeighborMarker: React.FC<{
  readonly marker: ProjectedSurveyMarker;
  readonly lbl: SurveyLabelPlacement | undefined;
  readonly isInteractive: boolean;
  readonly compact: boolean;
  readonly hitRadius: number;
  readonly neighborFontSize: number;
  readonly onNavigatePlace: (slug: string) => void;
}> = ({ marker: m, lbl, isInteractive, compact, hitRadius, neighborFontSize, onNavigatePlace }) => {
  const dot = (
    <circle
      cx={m.x}
      cy={m.y}
      r={compact ? 3.2 : 4.5}
      fill={m.inRadius ? 'var(--accent-secondary)' : 'var(--surface-card)'}
      stroke={m.inRadius ? 'var(--surface-card)' : 'var(--text-secondary)'}
      strokeWidth="1.2"
    />
  );

  const label =
    !compact && lbl ? (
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
    ) : null;

  if (!isInteractive) {
    return (
      <g pointerEvents="none">
        {dot}
        {label}
      </g>
    );
  }

  const distanceContext = `${m.place.full_name}, ${m.distanceMiles === 1 ? '1 mile' : `${m.distanceMiles} miles`} away`;
  const pinAriaLabel = !compact && lbl ? buildAccessibleName(lbl.text, distanceContext) : distanceContext;

  return (
    <g
      role="button"
      className={joinClasses('survey-neighbor-pin', cls(surveyMapStyles, 'survey-interactive-pin'))}
      tabIndex={0}
      aria-label={pinAriaLabel}
      onClick={() => {
        onNavigatePlace(m.place.slug);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onNavigatePlace(m.place.slug);
        }
      }}
    >
      <title>{`${m.place.full_name} (${m.distanceMiles}${SURVEY_NBSP}mi) — Open Place Profile`}</title>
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
      {dot}
      {label}
    </g>
  );
};

export const SurveyEdgeBadge: React.FC<{
  readonly badge: EdgeBadgeLayout;
  readonly hitRadius: number;
  readonly edgeBadgeFontSize: number;
  readonly onNavigatePlace: (slug: string) => void;
}> = ({ badge, hitRadius, edgeBadgeFontSize, onNavigatePlace }) => {
  const hitPadY = Math.max(0, (hitRadius * 2 - badge.rectH) / 2);
  const { place, distanceMiles, cardinal } = badge.indicator;

  const edgeAriaLabel = buildAccessibleName(
    badge.text,
    `${place.full_name}, ${distanceMiles === 1 ? '1 mile' : `${distanceMiles} miles`} ${cardinal}`
  );

  return (
    <g
      role="button"
      className={joinClasses('survey-edge-badge', cls(surveyMapStyles, 'survey-interactive-pin'))}
      tabIndex={0}
      aria-label={edgeAriaLabel}
      onClick={() => {
        onNavigatePlace(place.slug);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onNavigatePlace(place.slug);
        }
      }}
    >
      <title>{`${place.full_name} (${distanceMiles}${SURVEY_NBSP}mi ${cardinal}) — Open Place Profile`}</title>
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
};

export const SurveyMapChrome: React.FC<{
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly cy: number;
  readonly compact: boolean;
  readonly centerName: string;
  readonly centerPlacement: CenterLabelPlacement;
  readonly centerFontSize: number;
  readonly scaleBarPx: number;
  readonly scaleMiles: number;
  readonly scaleBarFontSize: number;
  readonly compassFontSize: number;
}> = ({
  width,
  height,
  cx,
  cy,
  compact,
  centerName,
  centerPlacement,
  centerFontSize,
  scaleBarPx,
  scaleMiles,
  scaleBarFontSize,
  compassFontSize,
}) => (
  <>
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
      {abbreviateSurveyLabel(centerName)}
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
          {`${scaleMiles}${SURVEY_NBSP}mi`}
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
  </>
);
