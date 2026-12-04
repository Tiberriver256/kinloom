import type React from 'react';
import type { DiagramPlacedNode, SemanticZoomLevel } from '../../lib/archivalTreeModel.js';

export const TABULAR_NUMS_STYLE: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' };

export interface NodeCardVisuals {
  readonly stroke: string;
  readonly strokeWidth: number;
  readonly strokeDasharray: string | undefined;
  readonly fill: string;
  readonly primaryTextFill: string;
  readonly secondaryTextFill: string;
  readonly className: string;
  readonly dataAnchor: 'true' | undefined;
}

export function resolveNodeCardVisuals(params: {
  readonly isDirect: boolean;
  readonly isSelected: boolean;
  readonly isLit: boolean;
  readonly isAnchor: boolean;
}): NodeCardVisuals {
  const { isDirect, isSelected, isLit, isAnchor } = params;
  let stroke = 'var(--border-control)';
  let strokeWidth = 1.15;
  if (isSelected) {
    stroke = 'var(--accent-primary)';
    strokeWidth = 2.6;
  } else if (isAnchor) {
    stroke = 'var(--accent-primary)';
    strokeWidth = 2.4;
  } else if (isLit) {
    stroke = 'var(--accent-primary)';
    strokeWidth = 2.1;
  } else if (isDirect) {
    stroke = 'var(--surface-header)';
    strokeWidth = 2;
  }

  return {
    stroke,
    strokeWidth,
    strokeDasharray: isDirect || isSelected || isLit || isAnchor ? undefined : '4 2',
    fill: isSelected ? 'var(--surface-action-primary)' : 'var(--surface-card)',
    primaryTextFill: isSelected ? 'var(--text-on-action-primary)' : 'var(--surface-header)',
    secondaryTextFill: isSelected ? 'var(--text-on-action-primary-muted)' : 'var(--text-secondary)',
    className: `tree-node-card${isDirect ? ' is-direct' : ' is-collateral'}${isSelected ? ' is-selected' : ''}${isLit ? ' is-lit' : ''}${isAnchor ? ' is-anchor' : ''}`,
    dataAnchor: isAnchor ? 'true' : undefined,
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
  readonly initials: string;
  readonly isSelected: boolean;
  readonly isLit: boolean;
  readonly primaryTextFill: string;
  readonly secondaryTextFill: string;
  readonly onThumbError: () => void;
}

const NodeCardDetailAvatar: React.FC<{
  readonly thumbUrl: string | null;
  readonly showSvgPortrait: boolean;
  readonly clipId: string;
  readonly initials: string;
  readonly isSelected: boolean;
  readonly isDirectOrLit: boolean;
  readonly onThumbError: () => void;
}> = ({ thumbUrl, showSvgPortrait, clipId, initials, isSelected, isDirectOrLit, onThumbError }) => (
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
    ) : (
      <text
        x={24}
        y={29.5}
        textAnchor="middle"
        fontSize="10"
        fontWeight="700"
        fontFamily="var(--font-mono)"
        fill={isSelected ? 'var(--text-inverse)' : 'var(--accent-primary)'}
      >
        {initials}
      </text>
    )}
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
  initials,
  isSelected,
  isLit,
  primaryTextFill,
  secondaryTextFill,
  onThumbError,
}) => {
  if (semanticZoom === 'overview') {
    return (
      <g clipPath={`url(#${cardClipId})`}>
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
        </text>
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
      </g>
    );
  }

  if (semanticZoom === 'compact') {
    return (
      <g clipPath={`url(#${cardClipId})`}>
        <text
          x={12}
          y={22}
          fontSize="11.5"
          fontWeight="700"
          fontFamily="var(--font-serif)"
          fill={primaryTextFill}
        >
          {compactName ?? displayName}
        </text>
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
      </g>
    );
  }

  return (
    <g clipPath={`url(#${cardClipId})`}>
      <NodeCardDetailAvatar
        thumbUrl={thumbUrl}
        showSvgPortrait={showSvgPortrait}
        clipId={clipId}
        initials={initials}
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
      </text>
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
    </g>
  );
};
