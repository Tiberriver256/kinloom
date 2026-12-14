import type { Person } from '@kinloom/core';
import React, { useMemo } from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import type {
  ArchivalDiagramLayout,
  DiagramEarlyLossStrip,
  DiagramUnionHub,
  LineageSpotlight,
  SemanticZoomLevel,
} from '../../lib/archivalTreeModel.js';
import { formatCardLifespan, formatEarlyLossAgeLabel, toRomanNumeral } from '../../lib/archivalTreeModel.js';
import { cx } from '../../lib/cx.js';
import { resolvePersonPortraitUrl } from '../../lib/personPortrait.js';
import { fitTreeCardNameToWidth } from '../../lib/treeNodeDisplay.js';
import { formatTreeLabelWithSuffix, KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import { initialsOf, resolveAssetUrl } from '../Atoms.js';
import { SvgFocusRing } from './SvgFocusRing.js';
import { isKeyboardFocusVisible } from './safeViewportFocus.js';
import treeCanvasStyles from './TreeCanvas.module.css';
import { GenBandsLayer, HangingRailItem, OrthogonalBusItem } from './TreeEdgesLayer.js';
import { type DiagramFocusRect, DiagramNodeCard, SiblingToggleItem } from './TreeNodesLayer.js';

const TABULAR_NUMS_STYLE: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' };
const MIN_SVG_TOUCH_TARGET = 54;
const SHARED_AVATAR_CLIP_ID = 'tree-avatar-clip-shared';

function getSharedCardClipId(width: number, height: number): string {
  return `tree-card-clip-${width}x${height}`;
}

const CanvasEarlyLossStrip: React.FC<{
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
        const safeChipId = chip.person.id.replace(/[^a-zA-Z0-9_-]/g, '_');
        const chipClipId = `tree-early-chip-clip-${safeChipId}`;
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
            <defs>
              <clipPath id={chipClipId}>
                <rect
                  x={2}
                  y={2}
                  width={Math.max(0, chip.width - 4)}
                  height={Math.max(0, chip.height - 4)}
                  rx={2}
                />
              </clipPath>
            </defs>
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
});

const CanvasUnionHub: React.FC<{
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

export interface TreeOrthogonalCanvasProps {
  readonly layout: ArchivalDiagramLayout;
  readonly spotlight: LineageSpotlight | null;
  readonly selectedPersonId: string | null;
  readonly anchorPersonId?: string | null;
  readonly semanticZoom: SemanticZoomLevel;
  readonly activeBranchLabel: string;
  readonly personThumbMap: ReadonlyMap<string, string>;
  readonly baseUrl: string;
  readonly onSelectPerson: (person: Person, fromKeyboard: boolean) => void;
  readonly onToggleUnionSiblings: (unionId: string) => void;
  readonly onFocusRect?: ((rect: DiagramFocusRect) => void) | undefined;
}

export const TreeOrthogonalCanvas: React.FC<TreeOrthogonalCanvasProps> = React.memo(
  ({
    layout,
    spotlight,
    selectedPersonId,
    anchorPersonId = null,
    semanticZoom,
    activeBranchLabel,
    personThumbMap,
    baseUrl,
    onSelectPerson,
    onToggleUnionSiblings,
    onFocusRect,
  }) => {
    const highlightedIds = spotlight?.highlightedPersonIds ?? null;
    const highlightedUnionIds = spotlight?.highlightedUnionIds ?? null;
    const hasSelection = highlightedIds !== null;

    const cardClipSpecs = useMemo(() => {
      const seen = new Map<
        string,
        { readonly id: string; readonly width: number; readonly height: number }
      >();
      for (const node of layout.nodes) {
        const id = getSharedCardClipId(node.width, node.height);
        if (!seen.has(id)) {
          seen.set(id, { id, width: node.width, height: node.height });
        }
      }
      return [...seen.values()];
    }, [layout.nodes]);

    const preparedNodes = useMemo(
      () =>
        layout.nodes.map((node) => {
          const p = node.person;
          const rawThumb = resolvePersonPortraitUrl(p, personThumbMap);
          const detailMaxWidthPx = Math.max(80, node.width - 44 - 10);
          const compactMaxWidthPx = Math.max(96, node.width - 24);
          const overviewMaxWidthPx = Math.max(96, node.width - 20);
          return {
            node,
            cardClipId: getSharedCardClipId(node.width, node.height),
            displayName: fitTreeCardNameToWidth(p.full_name, detailMaxWidthPx, 11.5),
            compactName: fitTreeCardNameToWidth(p.full_name, compactMaxWidthPx, 11.5),
            surnameOrGiven: fitTreeCardNameToWidth(p.full_name, overviewMaxWidthPx, 12),
            lifespan: formatCardLifespan(p),
            thumbUrl: rawThumb ? resolveAssetUrl(rawThumb, baseUrl) : null,
            initials: initialsOf(p.full_name),
          };
        }),
      [layout.nodes, personThumbMap, baseUrl]
    );

    return (
      <svg
        className={cx(
          treeCanvasStyles,
          `tree-canvas tree-canvas-${semanticZoom}${hasSelection ? ' has-selection' : ''}`
        )}
        width={layout.bounds.maxX}
        height={layout.bounds.maxY}
        viewBox={`${layout.bounds.minX} ${layout.bounds.minY} ${layout.bounds.maxX - layout.bounds.minX} ${layout.bounds.maxY - layout.bounds.minY}`}
        role="group"
        aria-label={formatTreeLabelWithSuffix(activeBranchLabel, KINLOOM_VOCABULARY.tree.chartCanvasSuffix)}
      >
        <defs>
          {cardClipSpecs.map((spec) => (
            <clipPath key={spec.id} id={spec.id}>
              <rect
                x={2}
                y={2}
                width={Math.max(0, spec.width - 4)}
                height={Math.max(0, spec.height - 4)}
                rx={2}
              />
            </clipPath>
          ))}
          <clipPath id={SHARED_AVATAR_CLIP_ID}>
            <circle cx={24} cy={26} r={13} />
          </clipPath>
        </defs>

        <GenBandsLayer genBands={layout.genBands} maxX={layout.bounds.maxX} />

        <g className={'tree-layer-buses'}>
          {layout.buses.map((bus) => (
            <OrthogonalBusItem
              key={bus.unionId}
              bus={bus}
              highlightedIds={highlightedIds}
              isUnionLit={Boolean(highlightedUnionIds?.has(bus.unionId))}
            />
          ))}
        </g>

        <g className={'tree-layer-hanging-rails'}>
          {layout.hangingRails.map((rail) => (
            <HangingRailItem key={`rail-${rail.unionId}`} rail={rail} highlightedIds={highlightedIds} />
          ))}
        </g>

        <g className={'tree-layer-early-strips'}>
          {layout.earlyLossStrips.map((strip) => (
            <CanvasEarlyLossStrip
              key={`early-${strip.unionId}`}
              strip={strip}
              selectedPersonId={selectedPersonId}
              highlightedIds={highlightedIds}
              onSelect={onSelectPerson}
              onFocusRect={onFocusRect}
            />
          ))}
        </g>

        <g className={'tree-layer-sibling-toggles'}>
          {layout.siblingToggles.map((toggle) => (
            <SiblingToggleItem
              key={`toggle-${toggle.unionId}`}
              toggle={toggle}
              isLit={Boolean(highlightedUnionIds?.has(toggle.unionId))}
              onToggle={onToggleUnionSiblings}
              onFocusRect={onFocusRect}
            />
          ))}
        </g>

        <g className={'tree-layer-hubs'}>
          {layout.hubs.map((hub) => (
            <CanvasUnionHub
              key={`hub-${hub.union.id}`}
              hub={hub}
              isLit={Boolean(
                highlightedUnionIds?.has(hub.union.id) ||
                  (highlightedIds && hub.union.partnerIds.some((pid) => highlightedIds.has(pid)))
              )}
            />
          ))}
        </g>

        <g className={'tree-layer-nodes'}>
          {preparedNodes.map((prepared) => {
            const pid = prepared.node.person.id;
            return (
              <DiagramNodeCard
                key={pid}
                node={prepared.node}
                displayName={prepared.displayName}
                compactName={prepared.compactName}
                surnameOrGiven={prepared.surnameOrGiven}
                lifespan={prepared.lifespan}
                thumbUrl={prepared.thumbUrl}
                initials={prepared.initials}
                isSelected={selectedPersonId === pid}
                isLit={Boolean(highlightedIds?.has(pid))}
                isAnchor={anchorPersonId === pid}
                semanticZoom={semanticZoom}
                sharedCardClipId={prepared.cardClipId}
                sharedAvatarClipId={SHARED_AVATAR_CLIP_ID}
                onSelect={onSelectPerson}
                onFocusRect={onFocusRect}
              />
            );
          })}
        </g>
      </svg>
    );
  }
);
