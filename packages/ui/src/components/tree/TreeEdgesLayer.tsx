import React from 'react';
import type {
  DiagramGenBand,
  DiagramHangingGridRail,
  DiagramOrthogonalBus,
  DiagramUnionHub,
} from '../../lib/archivalTreeModel.js';
import { toRomanNumeral } from '../../lib/archivalTreeModel.js';
import {
  isBusDropLit,
  resolveBusClassName,
  resolveBusStroke,
  resolveBusStrokeWidth,
  resolveDropPath,
  resolveStemPath,
} from './treeEdgesHelpers.js';

const TABULAR_NUMS_STYLE: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' };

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
  if (
    prev.bus !== next.bus ||
    prev.isUnionLit !== next.isUnionLit ||
    prev.bus.hubX !== next.bus.hubX ||
    prev.bus.hubY !== next.bus.hubY ||
    prev.bus.busY !== next.bus.busY ||
    prev.bus.railMinX !== next.bus.railMinX ||
    prev.bus.railMaxX !== next.bus.railMaxX ||
    prev.bus.isDirect !== next.bus.isDirect ||
    prev.bus.stemPoints !== next.bus.stemPoints ||
    prev.bus.childDrops !== next.bus.childDrops
  ) {
    return false;
  }
  if (prev.highlightedIds === next.highlightedIds) {
    return true;
  }
  const prevParentLit = Boolean(
    prev.highlightedIds && prev.bus.parentIds.some((pid) => prev.highlightedIds?.has(pid))
  );
  const nextParentLit = Boolean(
    next.highlightedIds && next.bus.parentIds.some((pid) => next.highlightedIds?.has(pid))
  );
  if (prevParentLit !== nextParentLit) {
    const anyDropAffected = next.bus.childDrops.some(
      (drop) =>
        Boolean(prevParentLit && prev.highlightedIds?.has(drop.childId)) !==
        Boolean(nextParentLit && next.highlightedIds?.has(drop.childId))
    );
    return !anyDropAffected;
  }
  if (!prevParentLit && !nextParentLit) {
    return true;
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
  const stemLit = isUnionLit;
  const railPath = `M ${bus.railMinX} ${bus.busY} H ${bus.railMaxX}`;
  const stemPath = resolveStemPath(bus);
  const stemStroke = resolveBusStroke(stemLit, bus.isDirect);

  return (
    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative SVG connector lines
    <g className={resolveBusClassName('tree-bus-group', bus.isDirect, stemLit)} aria-hidden="true">
      <path
        className={resolveBusClassName('tree-edge tree-bus-stem', bus.isDirect, stemLit)}
        d={stemPath}
        fill="none"
        stroke={stemStroke}
        strokeWidth={resolveBusStrokeWidth(stemLit, bus.isDirect, 2.6, 2.2, 1.3)}
        strokeLinecap="square"
      />
      {bus.railMaxX > bus.railMinX && (
        <path
          className={resolveBusClassName('tree-edge tree-bus-rail', bus.isDirect, stemLit)}
          d={railPath}
          fill="none"
          stroke={stemStroke}
          strokeWidth={resolveBusStrokeWidth(stemLit, bus.isDirect, 2.4, 2, 1.25)}
          strokeLinecap="square"
        />
      )}
      {bus.childDrops.map((drop) => {
        const dropLit = isBusDropLit(drop.childId, bus.parentIds, highlightedIds);
        return (
          <path
            key={`${bus.unionId}-${drop.childId}`}
            className={resolveBusClassName('tree-edge tree-bus-drop', drop.isDirect, dropLit)}
            d={resolveDropPath(drop, bus.busY)}
            fill="none"
            stroke={resolveBusStroke(dropLit, drop.isDirect)}
            strokeWidth={resolveBusStrokeWidth(dropLit, drop.isDirect, 2.6, 2.2, 1.25)}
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
  if (prev.highlightedIds === next.highlightedIds) {
    return true;
  }
  for (const cid of next.rail.childIds) {
    if (Boolean(prev.highlightedIds?.has(cid)) !== Boolean(next.highlightedIds?.has(cid))) {
      return false;
    }
  }
  for (const tick of next.rail.ticks) {
    if (Boolean(prev.highlightedIds?.has(tick.childId)) !== Boolean(next.highlightedIds?.has(tick.childId))) {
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
