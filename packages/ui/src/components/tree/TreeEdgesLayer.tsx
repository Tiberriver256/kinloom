import React from 'react';
import type {
  DiagramGenBand,
  DiagramHangingGridRail,
  DiagramOrthogonalBus,
  DiagramPoint,
  DiagramUnionHub,
} from '../../lib/archivalTreeModel.js';
import { toRomanNumeral } from '../../lib/archivalTreeModel.js';

const TABULAR_NUMS_STYLE: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' };

function pointsToOrthogonalPath(points: readonly DiagramPoint[]): string {
  if (points.length === 0) {
    return '';
  }
  const first = points[0];
  if (!first) return '';
  let d = `M ${first.x} ${first.y}`;
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const cur = points[i];
    if (!prev || !cur) continue;
    if (cur.x === prev.x) {
      d += ` V ${cur.y}`;
    } else if (cur.y === prev.y) {
      d += ` H ${cur.x}`;
    } else {
      d += ` L ${cur.x} ${cur.y}`;
    }
  }
  return d;
}

export const GenBandsLayer: React.FC<{
  readonly genBands: readonly DiagramGenBand[];
  readonly maxX: number;
}> = React.memo(({ genBands, maxX }) => (
  // biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative SVG generation bands
  <g className={'tree-gen-bands'} aria-hidden="true">
    {genBands.map((band) => (
      <g key={band.gen}>
        <line
          x1={16}
          y1={band.y + 26}
          x2={maxX - 16}
          y2={band.y + 26}
          stroke="var(--border-decorative)"
          strokeWidth="1"
          strokeDasharray="4 4"
        />
        <rect
          x={14}
          y={band.y + 11}
          width={120}
          height={28}
          rx={3}
          fill="var(--surface-card)"
          stroke="var(--border-control)"
        />
        <text
          x={74}
          y={band.y + 28.5}
          textAnchor="middle"
          fontSize="9.75"
          fontWeight="600"
          fontFamily="var(--font-mono)"
          style={TABULAR_NUMS_STYLE}
          paintOrder="stroke fill"
          stroke="var(--surface-card)"
          strokeWidth="2.5"
          strokeLinejoin="round"
          fill="var(--text-secondary)"
        >
          {band.label === band.yearRange ? band.label : `${band.label} · ${band.yearRange}`}
        </text>
      </g>
    ))}
  </g>
));

function areBusesEqual(
  prev: {
    readonly bus: DiagramOrthogonalBus;
    readonly highlightedIds: ReadonlySet<string> | null;
    readonly isUnionLit: boolean;
  },
  next: {
    readonly bus: DiagramOrthogonalBus;
    readonly highlightedIds: ReadonlySet<string> | null;
    readonly isUnionLit: boolean;
  }
): boolean {
  if (prev.bus !== next.bus || prev.isUnionLit !== next.isUnionLit) {
    return false;
  }
  const prevHas = prev.highlightedIds !== null;
  const nextHas = next.highlightedIds !== null;
  if (prevHas !== nextHas) {
    return false;
  }
  if (!nextHas) {
    return true;
  }
  const prevParentLit = prev.bus.parentIds.some((pid) => prev.highlightedIds?.has(pid));
  const nextParentLit = next.bus.parentIds.some((pid) => next.highlightedIds?.has(pid));
  if (prevParentLit !== nextParentLit) {
    return false;
  }
  for (const drop of next.bus.childDrops) {
    const prevDropLit = Boolean(prevParentLit && prev.highlightedIds?.has(drop.childId));
    const nextDropLit = Boolean(nextParentLit && next.highlightedIds?.has(drop.childId));
    if (prevDropLit !== nextDropLit) {
      return false;
    }
  }
  return true;
}

export const OrthogonalBusItem: React.FC<{
  readonly bus: DiagramOrthogonalBus;
  readonly highlightedIds: ReadonlySet<string> | null;
  readonly isUnionLit: boolean;
}> = React.memo(({ bus, highlightedIds, isUnionLit }) => {
  const hasSelection = highlightedIds !== null;
  const stemLit = isUnionLit;

  const railPath = `M ${bus.railMinX} ${bus.busY} H ${bus.railMaxX}`;
  const stemPath =
    bus.stemPoints.length >= 2
      ? pointsToOrthogonalPath(bus.stemPoints)
      : `M ${bus.hubX} ${bus.hubY} V ${bus.busY}`;

  return (
    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative SVG connector lines
    <g
      className={`tree-bus-group${bus.isDirect ? ' is-direct' : ''}${stemLit ? ' is-lit' : ''}`}
      aria-hidden="true"
    >
      <path
        className={`tree-edge tree-bus-stem${bus.isDirect ? ' is-direct' : ''}${stemLit ? ' is-lit' : ''}`}
        d={stemPath}
        fill="none"
        stroke={
          stemLit ? 'var(--accent-primary)' : bus.isDirect ? 'var(--surface-header)' : 'var(--border-control)'
        }
        strokeWidth={stemLit ? 2.6 : bus.isDirect ? 2.2 : 1.3}
        strokeLinecap="square"
      />
      {bus.railMaxX > bus.railMinX && (
        <path
          className={`tree-edge tree-bus-rail${bus.isDirect ? ' is-direct' : ''}${stemLit ? ' is-lit' : ''}`}
          d={railPath}
          fill="none"
          stroke={
            stemLit
              ? 'var(--accent-primary)'
              : bus.isDirect
                ? 'var(--surface-header)'
                : 'var(--border-control)'
          }
          strokeWidth={stemLit ? 2.4 : bus.isDirect ? 2 : 1.25}
          strokeLinecap="square"
        />
      )}
      {bus.childDrops.map((drop) => {
        const dropLit = Boolean(
          hasSelection &&
            highlightedIds.has(drop.childId) &&
            bus.parentIds.some((pid) => highlightedIds.has(pid))
        );
        const dropPath =
          drop.points.length >= 2
            ? pointsToOrthogonalPath(drop.points)
            : `M ${drop.x} ${bus.busY} V ${drop.toY}`;
        return (
          <path
            key={`${bus.unionId}-${drop.childId}`}
            className={`tree-edge tree-bus-drop${drop.isDirect ? ' is-direct' : ''}${dropLit ? ' is-lit' : ''}`}
            d={dropPath}
            fill="none"
            stroke={
              dropLit
                ? 'var(--accent-primary)'
                : drop.isDirect
                  ? 'var(--surface-header)'
                  : 'var(--border-control)'
            }
            strokeWidth={dropLit ? 2.6 : drop.isDirect ? 2.2 : 1.25}
            strokeLinecap="square"
          />
        );
      })}
    </g>
  );
}, areBusesEqual);

function areHangingRailsEqual(
  prev: {
    readonly rail: DiagramHangingGridRail;
    readonly highlightedIds: ReadonlySet<string> | null;
  },
  next: {
    readonly rail: DiagramHangingGridRail;
    readonly highlightedIds: ReadonlySet<string> | null;
  }
): boolean {
  if (prev.rail !== next.rail) {
    return false;
  }
  const prevHas = prev.highlightedIds !== null;
  const nextHas = next.highlightedIds !== null;
  if (prevHas !== nextHas) {
    return false;
  }
  if (!nextHas) {
    return true;
  }
  for (const cid of next.rail.childIds) {
    if (Boolean(prev.highlightedIds?.has(cid)) !== Boolean(next.highlightedIds?.has(cid))) {
      return false;
    }
  }
  return true;
}

export const HangingRailItem: React.FC<{
  readonly rail: DiagramHangingGridRail;
  readonly highlightedIds: ReadonlySet<string> | null;
}> = React.memo(({ rail, highlightedIds }) => {
  const anyChildLit = Boolean(highlightedIds && rail.childIds.some((cid) => highlightedIds.has(cid)));
  return (
    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative SVG hanging rail
    <g className={`tree-hanging-rail${anyChildLit ? ' is-lit' : ''}`} aria-hidden="true">
      <path
        className={`tree-edge${anyChildLit ? ' is-lit' : ''}`}
        d={`M ${rail.spineX} ${rail.topY} V ${rail.bottomY}`}
        fill="none"
        stroke={anyChildLit ? 'var(--accent-primary)' : 'var(--border-control)'}
        strokeWidth={anyChildLit ? 2 : 1.25}
      />
      {rail.ticks.map((tick) => {
        const tickLit = Boolean(highlightedIds?.has(tick.childId));
        return (
          <path
            key={`${rail.unionId}-tick-${tick.childId}`}
            className={`tree-edge${tickLit ? ' is-lit' : ''}`}
            d={`M ${rail.spineX} ${tick.y} H ${tick.toX}`}
            fill="none"
            stroke={tickLit ? 'var(--accent-primary)' : 'var(--border-control)'}
            strokeWidth={tickLit ? 2 : 1.2}
          />
        );
      })}
    </g>
  );
}, areHangingRailsEqual);

export const UnionHubItem: React.FC<{
  readonly hub: DiagramUnionHub;
  readonly isLit: boolean;
}> = React.memo(({ hub, isLit }) => {
  const isRemarriage = hub.union.totalMarriagesForPrimary > 1;
  const strokeColor = 'var(--accent-primary)';
  return (
    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative SVG union hub
    <g
      className={`tree-couple tree-union-hub${isLit ? ' is-lit' : ''}`}
      data-union-id={hub.union.id}
      aria-hidden="true"
    >
      {hub.union.kind === 'couple' && (
        <line
          x1={hub.leftX}
          y1={hub.connectorY}
          x2={hub.rightX}
          y2={hub.connectorY}
          stroke={strokeColor}
          strokeWidth={isLit ? 2.6 : 2}
        />
      )}
      <circle
        cx={hub.x}
        cy={hub.y}
        r={isRemarriage ? 9 : 6}
        fill={isLit ? 'var(--accent-primary)' : 'var(--surface-card)'}
        stroke={strokeColor}
        strokeWidth={isLit ? 2.2 : 1.8}
      />
      {isRemarriage && (
        <text
          x={hub.x}
          y={hub.y + 3.2}
          textAnchor="middle"
          fontSize="8.5"
          fontWeight="700"
          fontFamily="var(--font-mono)"
          style={TABULAR_NUMS_STYLE}
          paintOrder="stroke fill"
          stroke={isLit ? 'var(--accent-primary)' : 'var(--surface-card)'}
          strokeWidth="2"
          strokeLinejoin="round"
          fill={isLit ? 'var(--text-inverse)' : 'var(--accent-primary)'}
        >
          {toRomanNumeral(hub.union.marriageOrder)}
        </text>
      )}
    </g>
  );
});
