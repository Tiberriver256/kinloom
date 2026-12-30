import type { Person } from '@kinloom/core';
import React from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import type { DiagramEarlyLossStrip, DiagramUnionHub } from '../../lib/archivalTreeModel.js';
import { formatEarlyLossAgeLabel, toRomanNumeral } from '../../lib/archivalTreeModel.js';
import { fitTreeCardNameToWidth } from '../../lib/treeNodeDisplay.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import { SvgFocusRing } from './SvgFocusRing.js';
import { isKeyboardFocusVisible } from './safeViewportFocus.js';
import type { DiagramFocusRect } from './TreeNodesLayer.js';

const TABULAR_NUMS_STYLE: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' };
const MIN_SVG_TOUCH_TARGET = 54;

export function getSharedEarlyChipClipId(width: number, height: number): string {
  return `tree-early-chip-clip-${width}x${height}`;
}

export function areCanvasEarlyLossStripsEqual(
  prev: {
    readonly strip: DiagramEarlyLossStrip;
    readonly selectedPersonId: string | null;
    readonly highlightedIds: ReadonlySet<string> | null;
    readonly onSelect: (person: Person, fromKeyboard: boolean) => void;
    readonly onFocusRect?: ((rect: DiagramFocusRect) => void) | undefined;
  },
  next: {
    readonly strip: DiagramEarlyLossStrip;
    readonly selectedPersonId: string | null;
    readonly highlightedIds: ReadonlySet<string> | null;
    readonly onSelect: (person: Person, fromKeyboard: boolean) => void;
    readonly onFocusRect?: ((rect: DiagramFocusRect) => void) | undefined;
  }
): boolean {
  if (prev.strip !== next.strip || prev.onSelect !== next.onSelect || prev.onFocusRect !== next.onFocusRect) {
    return false;
  }
  const prevParentLit = Boolean(
    prev.highlightedIds && prev.strip.parentIds.some((pid) => prev.highlightedIds?.has(pid))
  );
  const nextParentLit = Boolean(
    next.highlightedIds && next.strip.parentIds.some((pid) => next.highlightedIds?.has(pid))
  );
  if (prevParentLit !== nextParentLit) {
    return false;
  }
  for (const chip of next.strip.chips) {
    const id = chip.person.id;
    if ((prev.selectedPersonId === id) !== (next.selectedPersonId === id)) {
      return false;
    }
    if (Boolean(prev.highlightedIds?.has(id)) !== Boolean(next.highlightedIds?.has(id))) {
      return false;
    }
  }
  return true;
}

export const CanvasEarlyLossStrip: React.FC<{
  readonly strip: DiagramEarlyLossStrip;
  readonly selectedPersonId: string | null;
  readonly highlightedIds: ReadonlySet<string> | null;
  readonly onSelect: (person: Person, fromKeyboard: boolean) => void;
  readonly onFocusRect?: ((rect: DiagramFocusRect) => void) | undefined;
}> = React.memo(({ strip, selectedPersonId, highlightedIds, onSelect, onFocusRect }) => {
  const anyLit = Boolean(
    highlightedIds &&
      (strip.parentIds.some((pid) => highlightedIds.has(pid)) ||
        strip.chips.some((chip) => highlightedIds.has(chip.person.id)))
  );
  const isStemInsideStrip = strip.stemFromX >= strip.x && strip.stemFromX <= strip.x + strip.width;
  const attachY = Math.round(strip.y + 14);
  const stripConnectorPath = isStemInsideStrip
    ? `M ${strip.stemFromX} ${strip.stemFromY} V ${strip.y}`
    : strip.stemFromX < strip.x
      ? `M ${strip.stemFromX} ${strip.stemFromY} V ${attachY} H ${strip.x}`
      : `M ${strip.stemFromX} ${strip.stemFromY} V ${attachY} H ${strip.x + strip.width}`;
  return (
    <g className={`tree-diagram-early-strip${anyLit ? ' is-lit' : ''}`} data-union-id={strip.unionId}>
      <title>{KINLOOM_VOCABULARY.tree.diedYoungTooltip}</title>
      <path
        className={`tree-edge${anyLit ? ' is-lit' : ''}`}
        d={stripConnectorPath}
        fill="none"
        stroke={anyLit ? 'var(--accent-primary)' : 'var(--border-control)'}
        strokeWidth="1.2"
        strokeDasharray="2 2"
      />
      <rect
        x={strip.x}
        y={strip.y}
        width={strip.width}
        height={strip.height}
        rx={4}
        fill="var(--surface-linen)"
        stroke="var(--border-decorative)"
        strokeWidth="1"
      />
      <text
        x={strip.x + 12}
        y={strip.y + 14}
        fontSize="12"
        fontWeight="600"
        fontFamily="var(--font-mono)"
        style={TABULAR_NUMS_STYLE}
        paintOrder="stroke fill"
        stroke="var(--surface-linen)"
        strokeWidth="2.5"
        strokeLinejoin="round"
        fill="var(--text-secondary)"
      >
        {KINLOOM_VOCABULARY.tree.diedYoung} ({strip.chips.length})
      </text>
      {strip.chips.map((chip) => {
        const isSelected = selectedPersonId === chip.person.id;
        const isLit = Boolean(highlightedIds?.has(chip.person.id));
        const chipClipId = getSharedEarlyChipClipId(chip.width, chip.height);
        const hitWidth = Math.max(chip.width, MIN_SVG_TOUCH_TARGET);
        const hitHeight = Math.max(chip.height, MIN_SVG_TOUCH_TARGET);
        const hitX = (chip.width - hitWidth) / 2;
        const hitY = (chip.height - hitHeight) / 2;
        const chipName = fitTreeCardNameToWidth(
          chip.person.given_name || chip.person.full_name,
          chip.width - 14,
          12
        );
        const chipAgeLabel = formatEarlyLossAgeLabel(chip.person);
        return (
          <g
            key={chip.person.id}
            role="button"
            tabIndex={0}
            className={`tree-node-card tree-diagram-early-chip${isSelected ? ' is-selected' : ''}${isLit ? ' is-lit' : ''}`}
            data-person-id={chip.person.id}
            aria-label={buildAccessibleName(
              [chipName, chipAgeLabel],
              chip.person.full_name !== chipName ? chip.person.full_name : undefined
            )}
            aria-pressed={isSelected}
            transform={`translate(${chip.x}, ${chip.y})`}
            onFocus={(e) => {
              if (isKeyboardFocusVisible(e.currentTarget)) {
                onFocusRect?.({ x: chip.x, y: chip.y, width: chip.width, height: chip.height });
              }
            }}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(chip.person, false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onSelect(chip.person, true);
              } else if (e.key === ' ') {
                e.preventDefault();
              }
            }}
            onKeyUp={(e) => {
              if (e.key === ' ') {
                e.preventDefault();
                onSelect(chip.person, true);
              }
            }}
          >
            <title>{chip.person.full_name}</title>
            <rect
              className="tree-hit-target"
              x={hitX}
              y={hitY}
              width={hitWidth}
              height={hitHeight}
              fill="transparent"
              pointerEvents="all"
            />
            <rect
              width={chip.width}
              height={chip.height}
              rx={3}
              fill={isSelected ? 'var(--surface-action-primary)' : 'var(--surface-card)'}
              stroke={isSelected || isLit ? 'var(--accent-primary)' : 'var(--border-control)'}
              strokeWidth={isSelected ? 1.8 : 1}
            />
            <SvgFocusRing shape="rect" x={0} y={0} width={chip.width} height={chip.height} rx={3} />
            <g clipPath={`url(#${chipClipId})`}>
              <text
                x={7}
                y={13}
                fontSize="12"
                fontWeight="600"
                fontFamily="var(--font-serif)"
                fill={isSelected ? 'var(--text-on-action-primary)' : 'var(--text-primary)'}
              >
                {chipName}
              </text>{' '}
              <text
                x={7}
                y={26}
                fontSize="12"
                fontFamily="var(--font-mono)"
                style={TABULAR_NUMS_STYLE}
                fill={isSelected ? 'var(--text-on-action-primary-muted)' : 'var(--text-secondary)'}
              >
                {chipAgeLabel}
              </text>
            </g>
          </g>
        );
      })}
    </g>
  );
}, areCanvasEarlyLossStripsEqual);

export const CanvasUnionHub: React.FC<{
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
        r={isRemarriage ? 10 : 6}
        fill={isLit ? 'var(--accent-primary)' : 'var(--surface-card)'}
        stroke={strokeColor}
        strokeWidth={isLit ? 2.2 : 1.8}
      />
      {isRemarriage && (
        <text
          x={hub.x}
          y={hub.y + 3.5}
          textAnchor="middle"
          fontSize="10"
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
