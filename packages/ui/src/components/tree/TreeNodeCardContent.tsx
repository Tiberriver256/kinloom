import type React from 'react';
import type { DiagramPlacedNode, SemanticZoomLevel } from '../../lib/archivalTreeModel.js';
import type { TreeColorLegendItem, TreeResearchClueBadge } from '../../lib/tree/treeColorOverlays.js';

export const TABULAR_NUMS_STYLE: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' };

export interface NodeCardVisuals {
  readonly stroke: string;
  readonly strokeWidth: number;
  readonly strokeDasharray: string | undefined;
  readonly fill: string;
  readonly accentBarFill: string | null;
  readonly primaryTextFill: string;
  readonly secondaryTextFill: string;
  readonly className: string;
  readonly dataAnchor: 'true' | undefined;
  readonly dataKinshipPath: 'true' | undefined;
}

export function resolveNodeCardVisuals(params: {
  readonly isDirect: boolean;
  readonly isSelected: boolean;
  readonly isLit: boolean;
  readonly isAnchor: boolean;
  readonly isOnKinshipPath?: boolean | undefined;
  readonly colorOverlayItem?: TreeColorLegendItem | null | undefined;
  readonly isLegendDimmed?: boolean | undefined;
}): NodeCardVisuals {
  const {
    isDirect,
    isSelected,
    isLit,
    isAnchor,
    isOnKinshipPath = false,
    colorOverlayItem = null,
    isLegendDimmed = false,
  } = params;
  let stroke = colorOverlayItem ? colorOverlayItem.style.stroke : 'var(--border-control)';
  let strokeWidth = colorOverlayItem ? 1.8 : 1.15;
  if (isSelected) {
    stroke = 'var(--accent-primary)';
    strokeWidth = 2.6;
  } else if (isAnchor || isOnKinshipPath) {
    stroke = 'var(--accent-primary)';
    strokeWidth = 2.4;
  } else if (isLit) {
    stroke = 'var(--accent-primary)';
    strokeWidth = 2.1;
  } else if (isDirect && !colorOverlayItem) {
    stroke = 'var(--surface-header)';
    strokeWidth = 2;
  }

  return {
    stroke,
    strokeWidth,
    strokeDasharray:
      isDirect || isSelected || isLit || isAnchor || isOnKinshipPath || colorOverlayItem ? undefined : '4 2',
    fill: isSelected
      ? 'var(--surface-action-primary)'
      : colorOverlayItem
        ? colorOverlayItem.style.fill
        : 'var(--surface-card)',
    accentBarFill: !isSelected && colorOverlayItem ? colorOverlayItem.style.stroke : null,
    primaryTextFill: isSelected ? 'var(--text-on-action-primary)' : 'var(--surface-header)',
    secondaryTextFill: isSelected ? 'var(--text-on-action-primary-muted)' : 'var(--text-secondary)',
    className: `tree-node-card${isDirect ? ' is-direct' : ' is-collateral'}${isSelected ? ' is-selected' : ''}${isLit ? ' is-lit' : ''}${isAnchor ? ' is-anchor' : ''}${isOnKinshipPath ? ' is-kinship-path' : ''}${isLegendDimmed ? ' is-legend-dimmed' : ''}`,
    dataAnchor: isAnchor ? 'true' : undefined,
    dataKinshipPath: isOnKinshipPath ? 'true' : undefined,
  };
}

export function handleSvgButtonKeyDown(e: React.KeyboardEvent<SVGGElement>, onActivate: () => void): void {
  if (e.key === 'Enter') {
    e.preventDefault();
    onActivate();
  } else if (e.key === ' ') {
    e.preventDefault();
  }
}

export function handleSvgButtonKeyUp(e: React.KeyboardEvent<SVGGElement>, onActivate: () => void): void {
  if (e.key === ' ') {
    e.preventDefault();
    onActivate();
  }
}

export function resolveStemConnectorPath(params: {
  readonly stemFromX: number;
  readonly stemFromY: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly attachY: number;
}): string {
  const { stemFromX, stemFromY, x, y, width, attachY } = params;
  const isStemInside = stemFromX >= x && stemFromX <= x + width;
  if (isStemInside) {
    return `M ${stemFromX} ${stemFromY} V ${y}`;
  }
  return stemFromX < x
    ? `M ${stemFromX} ${stemFromY} V ${attachY} H ${x}`
    : `M ${stemFromX} ${stemFromY} V ${attachY} H ${x + width}`;
}

export interface DiagramNodeCardContentProps {
  readonly node: DiagramPlacedNode;
  readonly semanticZoom: SemanticZoomLevel;
  readonly cardClipId: string;
  readonly clipId: string;
  readonly displayName: string;
  readonly compactName: string | undefined;
  readonly surnameOrGiven: string;
  readonly lifespan: string;
  readonly thumbUrl: string | null;
  readonly showSvgPortrait: boolean;
  readonly isSelected: boolean;
  readonly isLit: boolean;
  readonly primaryTextFill: string;
  readonly secondaryTextFill: string;
  readonly accentBarFill?: string | null | undefined;
  readonly researchClueBadge?: TreeResearchClueBadge | null | undefined;
  readonly onThumbError: () => void;
}

const NodeCardResearchClueBadge: React.FC<{
  readonly nodeWidth: number;
  readonly badge: TreeResearchClueBadge;
}> = ({ nodeWidth, badge }) => (
  // biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative SVG clue pill; status is included in card aria-label
  <g
    className="tree-node-research-clue"
    data-frontier-status={badge.status}
    aria-hidden="true"
    pointerEvents="none"
  >
    <rect
      x={nodeWidth - 22}
      y={5}
      width={17}
      height={15}
      rx={7.5}
      fill={badge.style.badgeBg}
      stroke={badge.style.stroke}
      strokeWidth="1.2"
    />
    <text
      x={nodeWidth - 13.5}
      y={16}
      textAnchor="middle"
      fontSize="10"
      fontWeight="700"
      fontFamily="var(--font-mono)"
      fill={badge.style.badgeFg}
    >
      {badge.glyph}
    </text>
  </g>
);

const NodeCardDetailAvatar: React.FC<{
  readonly thumbUrl: string | null;
  readonly showSvgPortrait: boolean;
  readonly clipId: string;
  readonly isSelected: boolean;
  readonly isDirectOrLit: boolean;
  readonly onThumbError: () => void;
}> = ({ thumbUrl, showSvgPortrait, clipId, isSelected, isDirectOrLit, onThumbError }) => (
  <>
    <circle
      cx={24}
      cy={26}
      r={13}
      fill={isSelected ? 'var(--accent-primary)' : 'var(--surface-linen)'}
      stroke={isDirectOrLit ? 'var(--accent-primary)' : 'var(--border-control)'}
      strokeWidth="1.2"
    />
    {showSvgPortrait && thumbUrl ? (
      <>
        <image
          href={thumbUrl}
          x={11}
          y={13}
          width={26}
          height={26}
          preserveAspectRatio="xMidYMid slice"
          clipPath={`url(#${clipId})`}
          onError={onThumbError}
        />
        <circle
          className={'tree-node-portrait-ring'}
          cx={24}
          cy={26}
          r={12.5}
          fill="none"
          stroke="color-mix(in srgb, var(--text-primary) 10%, transparent)"
          strokeWidth="1"
          pointerEvents="none"
        />
      </>
    ) : null}
  </>
);

export const DiagramNodeCardContent: React.FC<DiagramNodeCardContentProps> = ({
  node,
  semanticZoom,
  cardClipId,
  clipId,
  displayName,
  compactName,
  surnameOrGiven,
  lifespan,
  thumbUrl,
  showSvgPortrait,
  isSelected,
  isLit,
  primaryTextFill,
  secondaryTextFill,
  accentBarFill = null,
  researchClueBadge = null,
  onThumbError,
}) => {
  const accentStrip = accentBarFill ? (
    <rect
      x={2}
      y={1}
      width={Math.max(8, node.width - 4)}
      height={3}
      rx={1.5}
      fill={accentBarFill}
      pointerEvents="none"
    />
  ) : null;

  if (semanticZoom === 'overview') {
    return (
      <g clipPath={`url(#${cardClipId})`}>
        {accentStrip}
        <text
          x={node.width / 2}
          y={22}
          textAnchor="middle"
          fontSize="12"
          fontWeight="700"
          fontFamily="var(--font-serif)"
          fill={primaryTextFill}
        >
          {surnameOrGiven}
        </text>{' '}
        <text
          x={node.width / 2}
          y={39}
          textAnchor="middle"
          fontSize="10.5"
          fontFamily="var(--font-mono)"
          style={TABULAR_NUMS_STYLE}
          fill={secondaryTextFill}
        >
          {lifespan}
        </text>
        {researchClueBadge && <NodeCardResearchClueBadge nodeWidth={node.width} badge={researchClueBadge} />}
      </g>
    );
  }

  if (semanticZoom === 'compact') {
    return (
      <g clipPath={`url(#${cardClipId})`}>
        {accentStrip}
        <text
          x={12}
          y={22}
          fontSize="11.5"
          fontWeight="700"
          fontFamily="var(--font-serif)"
          fill={primaryTextFill}
        >
          {compactName ?? displayName}
        </text>{' '}
        <text
          x={12}
          y={39}
          fontSize="10.5"
          fontFamily="var(--font-mono)"
          style={TABULAR_NUMS_STYLE}
          fill={secondaryTextFill}
        >
          {lifespan}
        </text>
        {researchClueBadge && <NodeCardResearchClueBadge nodeWidth={node.width} badge={researchClueBadge} />}
      </g>
    );
  }

  return (
    <g clipPath={`url(#${cardClipId})`}>
      {accentStrip}
      <NodeCardDetailAvatar
        thumbUrl={thumbUrl}
        showSvgPortrait={showSvgPortrait}
        clipId={clipId}
        isSelected={isSelected}
        isDirectOrLit={node.isDirect || isLit}
        onThumbError={onThumbError}
      />
      <text
        x={44}
        y={22}
        fontSize="11.5"
        fontWeight="700"
        fontFamily="var(--font-serif)"
        fill={primaryTextFill}
      >
        {displayName}
      </text>{' '}
      <text
        x={44}
        y={38}
        fontSize="10.5"
        fontFamily="var(--font-mono)"
        style={TABULAR_NUMS_STYLE}
        fill={secondaryTextFill}
      >
        {lifespan}
      </text>
      {researchClueBadge && <NodeCardResearchClueBadge nodeWidth={node.width} badge={researchClueBadge} />}
    </g>
  );
};
