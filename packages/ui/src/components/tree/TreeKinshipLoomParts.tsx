import type { Person } from '@kinloom/core';
import React from 'react';
import { formatCardLifespan } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import type {
  KinshipLoomLabelPlacement,
  KinshipLoomLayout,
  KinshipLoomNode,
  KinshipLoomSpotlight,
  KinshipLoomThread,
} from '../../lib/tree/kinshipLoomModel.js';
import controlStyles from '../../styles/Controls.module.css';
import { StatusAnnouncer } from '../StatusAnnouncer.js';
import loomStyles from './TreeKinshipLoom.module.css';
import { sortLoomLabelsForRender, sortLoomNodesForRender } from './treeKinshipLoomHelpers.js';

export const KinshipLoomThreadItem: React.FC<{
  readonly thread: KinshipLoomThread;
  readonly isLit: boolean;
}> = React.memo(({ thread, isLit }) => (
  <path
    d={thread.path}
    data-lit={isLit ? 'true' : 'false'}
    className={cx(
      loomStyles,
      `kinship-loom-thread kind-${thread.kind}${thread.isCrossBranch ? ' is-cross-branch' : ''}${isLit ? ' is-lit' : ''}`
    )}
  />
));

export const KinshipLoomNodeItem: React.FC<{
  readonly node: KinshipLoomNode;
  readonly index: number;
  readonly isSelected: boolean;
  readonly isLit: boolean;
  readonly isFocus: boolean;
  readonly isRestingFocal: boolean;
  readonly hitRadius: number;
  readonly placement: KinshipLoomLabelPlacement | undefined;
  readonly onRegisterRef: (index: number, el: SVGGElement | null) => void;
  readonly onHoverStart: (personId: string) => void;
  readonly onHoverEnd: (personId: string) => void;
  readonly onFocusStart: (personId: string) => void;
  readonly onFocusEnd: (personId: string) => void;
  readonly onNodeFallbackClick: (person: Person, e: React.MouseEvent<SVGGElement>) => void;
  readonly onKeyDown: (e: React.KeyboardEvent<SVGGElement>, index: number, person: Person) => void;
}> = React.memo(
  ({
    node,
    index,
    isSelected,
    isLit,
    isFocus,
    isRestingFocal,
    hitRadius,
    placement,
    onRegisterRef,
    onHoverStart,
    onHoverEnd,
    onFocusStart,
    onFocusEnd,
    onNodeFallbackClick,
    onKeyDown,
  }) => {
    const pid = node.person.id;
    const lifespan = formatCardLifespan(node.person);
    const relBoxX = placement ? Math.round((placement.boxX - node.x) * 10) / 10 : 7;
    const relBoxY = placement ? Math.round((placement.boxY - node.y) * 10) / 10 : -8;
    const bridgeMinX = placement ? Math.min(-8, relBoxX) : 0;
    const bridgeMinY = placement ? Math.min(-8, relBoxY) : 0;
    const bridgeMaxX = placement ? Math.max(8, relBoxX + placement.width) : 0;
    const bridgeMaxY = placement ? Math.max(8, relBoxY + placement.height) : 0;

    return (
      <g
        ref={(el) => {
          onRegisterRef(index, el);
        }}
        transform={`translate(${node.x}, ${node.y})`}
        role="button"
        tabIndex={0}
        aria-label={`${node.person.full_name} (${lifespan})`}
        aria-pressed={isSelected}
        data-person-id={pid}
        data-lit={isLit ? 'true' : 'false'}
        className={cx(
          loomStyles,
          `kinship-loom-node${isLit ? ' is-lit' : ''}${isFocus ? ' is-focus' : ''}${node.isAnchor ? ' is-anchor' : ''}${isRestingFocal ? ' is-resting-focal' : ''}`
        )}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') {
            onHoverStart(pid);
          }
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') {
            onHoverEnd(pid);
          }
        }}
        onFocus={() => {
          onFocusStart(pid);
        }}
        onBlur={() => {
          onFocusEnd(pid);
        }}
        onClick={(e) => {
          onNodeFallbackClick(node.person, e);
        }}
        onKeyDown={(e) => {
          onKeyDown(e, index, node.person);
        }}
      >
        <circle r={hitRadius} pointerEvents="none" className={cx(loomStyles, 'kinship-loom-hit-target')} />
        {placement && (
          <rect
            x={bridgeMinX}
            y={bridgeMinY}
            width={bridgeMaxX - bridgeMinX}
            height={bridgeMaxY - bridgeMinY}
            pointerEvents="none"
            className={cx(loomStyles, 'kinship-loom-hit-target kinship-loom-hit-bridge')}
          />
        )}
        <circle r={isFocus ? 7 : node.isAnchor ? 6.5 : 5} className={cx(loomStyles, 'kinship-loom-dot')} />
      </g>
    );
  }
);

export interface KinshipLoomHeaderBarProps {
  readonly minYear: number;
  readonly maxYear: number;
  readonly nodeCount: number;
  readonly activeTracePerson: Person | null;
  readonly spotlight: KinshipLoomSpotlight | null;
  readonly isCompactViewport: boolean;
}

function formatKinshipLoomTraceAnnouncement(
  activeTracePerson: Person | null,
  spotlight: KinshipLoomSpotlight | null
): string {
  if (!activeTracePerson || !spotlight) {
    return '';
  }
  const ancestorWord = spotlight.ancestorCount === 1 ? 'ancestor' : 'ancestors';
  const descendantWord = spotlight.descendantCount === 1 ? 'descendant' : 'descendants';
  return `${activeTracePerson.full_name} (${formatCardLifespan(activeTracePerson)}), ${spotlight.ancestorCount} ${ancestorWord}, ${spotlight.descendantCount} ${descendantWord}`;
}

export const KinshipLoomHeaderBar: React.FC<KinshipLoomHeaderBarProps> = ({
  minYear,
  maxYear,
  nodeCount,
  activeTracePerson,
  spotlight,
  isCompactViewport,
}) => {
  const traceAnnouncement = formatKinshipLoomTraceAnnouncement(activeTracePerson, spotlight);

  return (
    <>
      <StatusAnnouncer message={traceAnnouncement} />
      <div
        className={cx(
          loomStyles,
          `kinship-loom-bar${activeTracePerson && spotlight ? ' has-active-trace' : ''}`
        )}
      >
        <div className={cx(loomStyles, 'kinship-loom-meta')}>
          <span className={cx(loomStyles, 'kinship-loom-title')}>Kinship Loom</span>
          <span className={cx(loomStyles, 'kinship-loom-span')}>
            {minYear}–{maxYear} · {nodeCount} {nodeCount === 1 ? 'person' : 'people'}
          </span>
          {activeTracePerson && spotlight ? (
            <span className={cx(loomStyles, 'kinship-loom-trace')}>
              {!isCompactViewport && (
                <span className={cx(loomStyles, 'kinship-loom-trace-prefix')}>Trace My Thread: </span>
              )}
              <strong>{activeTracePerson.full_name}</strong> ({formatCardLifespan(activeTracePerson)}){' · '}
              {spotlight.ancestorCount} {spotlight.ancestorCount === 1 ? 'ancestor' : 'ancestors'},{' '}
              {spotlight.descendantCount} {spotlight.descendantCount === 1 ? 'descendant' : 'descendants'}
            </span>
          ) : (
            <span className={cx(loomStyles, 'kinship-loom-hint')}>
              Select any person to trace their thread
            </span>
          )}
        </div>
      </div>

      {isCompactViewport && !activeTracePerson && (
        <div className={cx(loomStyles, 'kinship-loom-mobile-legend')}>
          <span>Tap a dot to trace</span>
          <span className={cx(loomStyles, 'kinship-loom-legend-key')} aria-hidden="true">
            <span>— Parent</span>
            <span>┄ Spouse</span>
          </span>
        </div>
      )}
    </>
  );
};

export interface KinshipLoomLabelsLayerProps {
  readonly nodes: readonly KinshipLoomNode[];
  readonly labelPlacements: ReadonlyMap<string, KinshipLoomLabelPlacement>;
  readonly spotlight: KinshipLoomSpotlight | null;
  readonly activeTraceId: string | null;
  readonly focalPersonId: string | null;
  readonly hasSpotlight: boolean;
  readonly onNodeFallbackClick: (person: Person, e: React.MouseEvent<SVGGElement>) => void;
}

export const KinshipLoomLabelsLayer: React.FC<KinshipLoomLabelsLayerProps> = ({
  nodes,
  labelPlacements,
  spotlight,
  activeTraceId,
  focalPersonId,
  hasSpotlight,
  onNodeFallbackClick,
}) => {
  const orderedNodes = sortLoomLabelsForRender(nodes, labelPlacements, activeTraceId, focalPersonId);
  return (
    <g className={cx(loomStyles, 'kinship-loom-labels')} pointerEvents="none">
      {orderedNodes.map((node) => {
        const pid = node.person.id;
        const placement = labelPlacements.get(pid);
        if (!placement) {
          return null;
        }
        const isLit = Boolean(spotlight?.highlightedPersonIds.has(pid));
        const isFocus = activeTraceId === pid;
        const isRestingFocal = !hasSpotlight && focalPersonId === pid;
        return (
          // biome-ignore lint/a11y/noStaticElementInteractions: keyboard interaction is handled by the focusable node button; label layer delegates fallback clicks in jsdom
          <g
            key={`lbl-${pid}`}
            data-label-person-id={pid}
            className={cx(
              loomStyles,
              `kinship-loom-node${isLit ? ' is-lit' : ''}${isFocus ? ' is-focus' : ''}${node.isAnchor ? ' is-anchor' : ''}${isRestingFocal ? ' is-resting-focal' : ''}`
            )}
            onClick={(e) => {
              onNodeFallbackClick(node.person, e);
            }}
          >
            {placement.hasLeader && (
              <line
                x1={node.x}
                y1={node.y}
                x2={placement.x}
                y2={placement.y}
                className={cx(loomStyles, 'kinship-loom-label-leader')}
              />
            )}
            <rect
              x={placement.boxX - (isRestingFocal ? 3 : 0)}
              y={placement.boxY - (isRestingFocal ? 2 : 0)}
              width={placement.width + (isRestingFocal ? 6 : 0)}
              height={placement.height + (isRestingFocal ? 4 : 0)}
              rx={isRestingFocal ? 8 : 5}
              className={cx(loomStyles, `kinship-loom-label-bg${isRestingFocal ? ' is-focal-pill' : ''}`)}
            />
            <text
              x={placement.x}
              y={placement.y + 4}
              textAnchor={placement.textAnchor}
              data-label-y={placement.y}
              className={cx(loomStyles, 'kinship-loom-node-label')}
            >
              {node.person.full_name}
            </text>
          </g>
        );
      })}
    </g>
  );
};

export interface KinshipLoomSvgCanvasProps {
  readonly scrollWrapRef: React.RefObject<HTMLDivElement | null>;
  readonly svgRef: React.RefObject<SVGSVGElement | null>;
  readonly layout: KinshipLoomLayout;
  readonly familyLabel: string;
  readonly hasSpotlight: boolean;
  readonly isFitMode: boolean;
  readonly svgStyle: React.CSSProperties | undefined;
  readonly spotlight: KinshipLoomSpotlight | null;
  readonly selectedPersonId: string | null;
  readonly activeTraceId: string | null;
  readonly focalPersonId: string | null;
  readonly visibleLabelIds: ReadonlySet<string>;
  readonly hitRadius: number;
  readonly labelPlacements: ReadonlyMap<string, KinshipLoomLabelPlacement>;
  readonly onTouchStart: (e: React.TouchEvent<HTMLDivElement>) => void;
  readonly onTouchMove: (e: React.TouchEvent<HTMLDivElement>) => void;
  readonly onTouchEnd: (e: React.TouchEvent<HTMLDivElement>) => void;
  readonly onPointerDownSvg: () => void;
  readonly onKeyDownSvg: () => void;
  readonly onSvgClick: (e: React.MouseEvent<SVGSVGElement>) => void;
  readonly onRegisterNodeRef: (index: number, el: SVGGElement | null) => void;
  readonly onHoverStart: (personId: string) => void;
  readonly onHoverEnd: (personId: string) => void;
  readonly onFocusStart: (personId: string) => void;
  readonly onFocusEnd: (personId: string) => void;
  readonly onNodeFallbackClick: (person: Person, e: React.MouseEvent<SVGGElement>) => void;
  readonly onNodeKeyDown: (e: React.KeyboardEvent<SVGGElement>, index: number, person: Person) => void;
}

export const KinshipLoomSvgCanvas: React.FC<KinshipLoomSvgCanvasProps> = ({
  scrollWrapRef,
  svgRef,
  layout,
  familyLabel,
  hasSpotlight,
  isFitMode,
  svgStyle,
  spotlight,
  selectedPersonId,
  activeTraceId,
  focalPersonId,
  visibleLabelIds,
  hitRadius,
  labelPlacements,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onPointerDownSvg,
  onKeyDownSvg,
  onSvgClick,
  onRegisterNodeRef,
  onHoverStart,
  onHoverEnd,
  onFocusStart,
  onFocusEnd,
  onNodeFallbackClick,
  onNodeKeyDown,
}) => {
  const orderedNodes = sortLoomNodesForRender(layout.nodes, focalPersonId, visibleLabelIds);

  return (
    <div
      ref={scrollWrapRef}
      className={cx(loomStyles, 'kinship-loom-canvas-wrap')}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
    >
      <svg
        ref={svgRef}
        className={cx(
          loomStyles,
          `kinship-loom-svg${hasSpotlight ? ' has-spotlight' : ''}${isFitMode ? ' is-fit' : ''}`
        )}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        style={svgStyle}
        role="group"
        aria-label={`${familyLabel} birth-year river constellation (${layout.minYear}–${layout.maxYear})`}
        onPointerDown={onPointerDownSvg}
        onKeyDown={onKeyDownSvg}
        onClick={onSvgClick}
      >
        <g className={cx(loomStyles, 'kinship-loom-axis')}>
          {layout.decadeTicks.map((tick) => (
            <g key={tick.year} transform={`translate(0, ${tick.y})`}>
              <line
                x1={64}
                y1={0}
                x2={layout.width - 24}
                y2={0}
                className={cx(loomStyles, 'kinship-loom-gridline')}
              />
              <text x={56} y={4} textAnchor="end" className={cx(loomStyles, 'kinship-loom-year-label')}>
                {tick.year}
              </text>
            </g>
          ))}
        </g>

        <g className={cx(loomStyles, 'kinship-loom-threads')}>
          {layout.threads.map((thread) => (
            <KinshipLoomThreadItem
              key={thread.id}
              thread={thread}
              isLit={Boolean(
                spotlight?.highlightedPersonIds.has(thread.fromPersonId) &&
                  spotlight.highlightedPersonIds.has(thread.toPersonId)
              )}
            />
          ))}
        </g>

        <g className={cx(loomStyles, 'kinship-loom-nodes')}>
          {orderedNodes.map(({ node, idx }) => {
            const pid = node.person.id;
            return (
              <KinshipLoomNodeItem
                key={pid}
                node={node}
                index={idx}
                isSelected={selectedPersonId === pid}
                isLit={Boolean(spotlight?.highlightedPersonIds.has(pid))}
                isFocus={activeTraceId === pid}
                isRestingFocal={!hasSpotlight && focalPersonId === pid}
                hitRadius={hitRadius}
                placement={labelPlacements.get(pid)}
                onRegisterRef={onRegisterNodeRef}
                onHoverStart={onHoverStart}
                onHoverEnd={onHoverEnd}
                onFocusStart={onFocusStart}
                onFocusEnd={onFocusEnd}
                onNodeFallbackClick={onNodeFallbackClick}
                onKeyDown={onNodeKeyDown}
              />
            );
          })}
        </g>

        <KinshipLoomLabelsLayer
          nodes={layout.nodes}
          labelPlacements={labelPlacements}
          spotlight={spotlight}
          activeTraceId={activeTraceId}
          focalPersonId={focalPersonId}
          hasSpotlight={hasSpotlight}
          onNodeFallbackClick={onNodeFallbackClick}
        />
      </svg>
    </div>
  );
};

export interface KinshipLoomZoomControlsProps {
  readonly isFitMode: boolean;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onToggleFit: () => void;
}

export const KinshipLoomZoomControls: React.FC<KinshipLoomZoomControlsProps> = ({
  isFitMode,
  onZoomIn,
  onZoomOut,
  onToggleFit,
}) => {
  const zoomBtnClass = joinClasses(cx(controlStyles, 'pill-btn'), cx(loomStyles, 'kinship-loom-zoom-btn'));
  return (
    <div
      className={cx(loomStyles, 'kinship-loom-zoom-controls')}
      role="group"
      aria-label="Kinship Loom zoom controls"
    >
      <button
        type="button"
        className={zoomBtnClass}
        aria-label="Zoom in Kinship Loom"
        title="Zoom in"
        onClick={onZoomIn}
      >
        +
      </button>
      <button
        type="button"
        className={zoomBtnClass}
        aria-label="Zoom out Kinship Loom"
        title="Zoom out"
        onClick={onZoomOut}
      >
        −
      </button>
      <button
        type="button"
        className={joinClasses(
          cx(controlStyles, `pill-btn${isFitMode ? ' active' : ''}`),
          cx(loomStyles, 'kinship-loom-zoom-btn')
        )}
        aria-pressed={isFitMode}
        title={isFitMode ? 'Return to 1:1 readable scale' : 'Fit full river to viewport'}
        onClick={onToggleFit}
      >
        Fit
      </button>
    </div>
  );
};
