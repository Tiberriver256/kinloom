import type { Person } from '@kinloom/core';
import type React from 'react';
import { memo } from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import type { FanWedge } from '../../lib/tree/fanChartLayout.js';
import type { TreeColorLegendItem, TreeResearchClueBadge } from '../../lib/tree/treeColorOverlays.js';
import { formatCardLifespan } from '../../lib/tree/types.js';
import fanStyles from './TreeFanChart.module.css';

const ancestorPathSetCache = new WeakMap<readonly string[], ReadonlySet<string>>();

function getAncestorPathSet(ids: readonly string[]): ReadonlySet<string> {
  let cached = ancestorPathSetCache.get(ids);
  if (!cached) {
    cached = new Set(ids);
    ancestorPathSetCache.set(ids, cached);
  }
  return cached;
}

function splitHubNameLines(fullName: string): readonly [string, string | null] {
  const trimmed = fullName.trim();
  if (trimmed.length <= 16) {
    return [trimmed, null];
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length < 2) {
    return [`${trimmed.slice(0, 15)}…`, null];
  }
  const mid = Math.ceil(parts.length / 2);
  const first = parts.slice(0, mid).join(' ');
  const second = parts.slice(mid).join(' ');
  return [
    first.length > 17 ? `${first.slice(0, 16)}…` : first,
    second.length > 17 ? `${second.slice(0, 16)}…` : second,
  ];
}

function polarBadgePosition(
  outerRadius: number,
  midAngleDeg: number
): { readonly x: number; readonly y: number } {
  const rad = (midAngleDeg * Math.PI) / 180;
  const r = Math.max(24, outerRadius - 12);
  return {
    x: Number((r * Math.cos(rad)).toFixed(2)),
    y: Number((r * Math.sin(rad)).toFixed(2)),
  };
}

function buildWedgeClass(params: {
  readonly quadrant: FanWedge['quadrant'];
  readonly hasPerson: boolean;
  readonly isSelected: boolean;
  readonly isLit: boolean;
  readonly isDimmed: boolean;
}): string {
  return [
    'fan-wedge',
    params.hasPerson ? `fan-wedge-${params.quadrant}` : 'fan-wedge-empty',
    params.isSelected ? 'is-selected' : '',
    params.isLit ? 'is-path-lit' : '',
    params.isDimmed ? 'is-dimmed' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

function FanWedgeLabel({ wedge }: { readonly wedge: FanWedge }) {
  const hasSecondLine = Boolean(wedge.secondaryName);
  const hasDates = wedge.lifespanLabel.length > 0;
  const nameDy = hasSecondLine ? -7 : hasDates ? -4 : 3;

  return (
    <g transform={`translate(${wedge.labelX}, ${wedge.labelY}) rotate(${wedge.labelRotationDeg})`}>
      <text
        className={cx(fanStyles, 'fan-wedge-name')}
        textAnchor="middle"
        fontSize={wedge.fontSize}
        y={nameDy}
      >
        {wedge.displayName}
      </text>
      {wedge.secondaryName && (
        <text className={cx(fanStyles, 'fan-wedge-name')} textAnchor="middle" fontSize={wedge.fontSize} y={5}>
          {wedge.secondaryName}
        </text>
      )}
      {hasDates && (
        <text
          className={cx(fanStyles, 'fan-wedge-dates')}
          textAnchor="middle"
          fontSize={Math.max(8.5, wedge.fontSize - 2.5)}
          y={hasSecondLine ? 17 : 10}
        >
          {wedge.lifespanLabel}
        </text>
      )}
    </g>
  );
}

function FanClueBadgeGlyph({
  badge,
  x,
  y,
  radius,
  fontSize,
}: {
  readonly badge: TreeResearchClueBadge;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly fontSize: number;
}) {
  return (
    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative SVG clue badge; status is in parent aria-label
    <g
      className={cx(fanStyles, 'fan-wedge-clue')}
      transform={`translate(${x}, ${y})`}
      aria-hidden="true"
      pointerEvents="none"
    >
      <circle r={radius} fill={badge.style.badgeBg} stroke={badge.style.stroke} strokeWidth={1.2} />
      <text
        textAnchor="middle"
        y={3.2}
        fontSize={fontSize}
        fontWeight={700}
        fontFamily="var(--font-mono)"
        fill={badge.style.badgeFg}
      >
        {badge.glyph}
      </text>
    </g>
  );
}

export interface FanWedgeItemProps {
  readonly wedge: FanWedge;
  readonly isSelected: boolean;
  readonly isLit: boolean;
  readonly isDimmed: boolean;
  readonly isLegendDimmed?: boolean | undefined;
  readonly showLabel: boolean;
  readonly showClueBadge: boolean;
  readonly colorOverlayItem: TreeColorLegendItem | null;
  readonly researchClueBadge: TreeResearchClueBadge | null;
  readonly didDragMoveRef?: React.RefObject<boolean> | undefined;
  readonly onSelectPerson: (person: Person, fromKeyboard?: boolean) => void;
  readonly onChangeFocalPerson: (person: Person) => void;
  readonly onHoverPathChange: (ids: ReadonlySet<string> | null) => void;
}

export const FanWedgeItem: React.FC<FanWedgeItemProps> = memo(function FanWedgeItem({
  wedge,
  isSelected,
  isLit,
  isDimmed,
  isLegendDimmed = false,
  showLabel,
  showClueBadge,
  colorOverlayItem,
  researchClueBadge,
  didDragMoveRef,
  onSelectPerson,
  onChangeFocalPerson,
  onHoverPathChange,
}) {
  const person = wedge.person;
  const wedgeClass = buildWedgeClass({
    quadrant: wedge.quadrant,
    hasPerson: Boolean(person),
    isSelected,
    isLit,
    isDimmed,
  });

  if (!person) {
    return (
      <g className={cx(fanStyles, wedgeClass)}>
        <path d={wedge.pathD} className={cx(fanStyles, 'fan-wedge-path')} />
      </g>
    );
  }

  const lifespan = formatCardLifespan(person);
  const baseOverlayStroke = colorOverlayItem && !isSelected ? colorOverlayItem.style.stroke : undefined;
  const pathStyle: React.CSSProperties | undefined =
    colorOverlayItem && !isSelected
      ? {
          fill: colorOverlayItem.style.fill,
          stroke: isLit ? 'var(--accent-primary)' : colorOverlayItem.style.stroke,
        }
      : undefined;

  const ariaLabel = [
    `${person.full_name}, ${lifespan}, generation ${wedge.gen} ancestor`,
    colorOverlayItem?.label,
    researchClueBadge?.fullLabel,
  ]
    .filter(Boolean)
    .join(', ');

  const titleText = [
    `${person.full_name} (${lifespan})`,
    colorOverlayItem?.label,
    researchClueBadge?.shortLabel,
  ]
    .filter(Boolean)
    .join(' — ');

  const cluePt =
    researchClueBadge && showClueBadge ? polarBadgePosition(wedge.outerRadius, wedge.midAngleDeg) : null;

  return (
    <g
      className={cx(fanStyles, wedgeClass)}
      role="button"
      tabIndex={0}
      data-person-id={person.id}
      data-legend-dimmed={isLegendDimmed ? 'true' : undefined}
      data-color-key={colorOverlayItem?.key}
      data-frontier-status={researchClueBadge?.status}
      aria-label={ariaLabel}
      onClick={() => {
        if (!didDragMoveRef?.current) {
          onSelectPerson(person, false);
        }
      }}
      onDoubleClick={() => {
        if (!didDragMoveRef?.current) {
          onChangeFocalPerson(person);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelectPerson(person, true);
        }
      }}
      onMouseEnter={() => {
        onHoverPathChange(getAncestorPathSet(wedge.ancestorPathIds));
      }}
      onMouseLeave={() => {
        onHoverPathChange(null);
      }}
    >
      <title>{titleText}</title>
      <path
        d={wedge.pathD}
        className={cx(fanStyles, 'fan-wedge-path')}
        data-overlay-stroke={baseOverlayStroke}
        style={pathStyle}
      />
      {showLabel && <FanWedgeLabel wedge={wedge} />}
      {researchClueBadge && cluePt && (
        <FanClueBadgeGlyph badge={researchClueBadge} x={cluePt.x} y={cluePt.y} radius={7.5} fontSize={9} />
      )}
    </g>
  );
});

export interface FanCenterHubProps {
  readonly focalPerson: Person;
  readonly hubColorOverlay: TreeColorLegendItem | null;
  readonly hubClueBadge: TreeResearchClueBadge | null;
  readonly hubDimmed: boolean;
  readonly didDragMoveRef?: React.RefObject<boolean> | undefined;
  readonly onSelectPerson: (person: Person, fromKeyboard?: boolean) => void;
}

export const FanCenterHub: React.FC<FanCenterHubProps> = memo(function FanCenterHub({
  focalPerson,
  hubColorOverlay,
  hubClueBadge,
  hubDimmed,
  didDragMoveRef,
  onSelectPerson,
}) {
  const [hubLine1, hubLine2] = splitHubNameLines(focalPerson.full_name);
  const hubDates = formatCardLifespan(focalPerson);
  const detailText = [
    `Focal person: ${focalPerson.full_name}, ${hubDates}`,
    hubColorOverlay?.label,
    hubClueBadge?.fullLabel,
  ]
    .filter(Boolean)
    .join(', ');
  const titleText = [
    `${focalPerson.full_name} (${hubDates})`,
    hubColorOverlay?.label,
    hubClueBadge?.shortLabel,
  ]
    .filter(Boolean)
    .join(' — ');

  return (
    <g
      className={cx(fanStyles, `fan-hub-group${hubDimmed ? ' is-dimmed' : ''}`)}
      role="button"
      tabIndex={0}
      data-person-id={focalPerson.id}
      data-color-key={hubColorOverlay?.key}
      data-frontier-status={hubClueBadge?.status}
      aria-label={buildAccessibleName('Center', detailText)}
      onClick={() => {
        if (!didDragMoveRef?.current) {
          onSelectPerson(focalPerson, false);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelectPerson(focalPerson, true);
        }
      }}
    >
      <title>{titleText}</title>
      <circle
        cx={0}
        cy={0}
        r={82}
        className={cx(fanStyles, 'fan-hub-circle')}
        style={
          hubColorOverlay
            ? { fill: hubColorOverlay.style.fill, stroke: hubColorOverlay.style.stroke }
            : undefined
        }
      />
      <text className={cx(fanStyles, 'fan-hub-eyebrow')} textAnchor="middle" y={-24}>
        Center
      </text>
      <text className={cx(fanStyles, 'fan-hub-name')} textAnchor="middle" y={hubLine2 ? -4 : 2}>
        {hubLine1}
      </text>
      {hubLine2 && (
        <text className={cx(fanStyles, 'fan-hub-name')} textAnchor="middle" y={13}>
          {hubLine2}
        </text>
      )}
      <text className={cx(fanStyles, 'fan-hub-dates')} textAnchor="middle" y={hubLine2 ? 31 : 22}>
        {hubDates}
      </text>
      {hubClueBadge && <FanClueBadgeGlyph badge={hubClueBadge} x={0} y={50} radius={8.5} fontSize={9.5} />}
    </g>
  );
});

export interface FanFamilyStripProps {
  readonly spouses: readonly Person[];
  readonly childrenList: readonly Person[];
  readonly onChangeFocalPerson: (person: Person) => void;
}

export const FanFamilyStrip: React.FC<FanFamilyStripProps> = memo(function FanFamilyStrip({
  spouses,
  childrenList,
  onChangeFocalPerson,
}) {
  if (spouses.length === 0 && childrenList.length === 0) {
    return null;
  }

  return (
    <div className={cx(fanStyles, 'fan-family-strip')}>
      {spouses.length > 0 && (
        <div className={cx(fanStyles, 'fan-family-row')}>
          <span className={cx(fanStyles, 'fan-family-label')}>
            {spouses.length === 1 ? 'Spouse' : 'Spouses'}
          </span>
          <div className={cx(fanStyles, 'fan-family-chips')}>
            {spouses.map((spouse) => (
              <button
                key={spouse.id}
                type="button"
                className={cx(fanStyles, 'fan-family-chip')}
                onClick={() => {
                  onChangeFocalPerson(spouse);
                }}
              >
                <span className={cx(fanStyles, 'fan-family-chip-name')}>{spouse.full_name}</span>
                <span className={cx(fanStyles, 'fan-family-chip-dates')}>{formatCardLifespan(spouse)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {childrenList.length > 0 && (
        <div className={cx(fanStyles, 'fan-family-row')}>
          <span className={cx(fanStyles, 'fan-family-label')}>Children ({childrenList.length})</span>
          <div className={cx(fanStyles, 'fan-family-chips')}>
            {childrenList.map((child) => (
              <button
                key={child.id}
                type="button"
                className={cx(fanStyles, 'fan-family-chip')}
                onClick={() => {
                  onChangeFocalPerson(child);
                }}
              >
                <span className={cx(fanStyles, 'fan-family-chip-name')}>{child.full_name}</span>
                <span className={cx(fanStyles, 'fan-family-chip-dates')}>{formatCardLifespan(child)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});
