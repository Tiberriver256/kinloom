import type { Person } from '@kinloom/core';
import React, { useState } from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import type {
  DiagramPlacedNode,
  DiagramSiblingToggle,
  SemanticZoomLevel,
} from '../../lib/archivalTreeModel.js';
import { formatUnionOtherChildrenLabel } from '../../lib/archivalTreeModel.js';
import { SvgFocusRing } from './SvgFocusRing.js';
import { isKeyboardFocusVisible } from './safeViewportFocus.js';
import {
  DiagramNodeCardContent,
  handleSvgButtonKeyDown,
  handleSvgButtonKeyUp,
  resolveNodeCardVisuals,
  resolveStemConnectorPath,
  TABULAR_NUMS_STYLE,
} from './TreeNodeCardContent.js';

const MIN_SVG_TOUCH_TARGET = 54;

export interface DiagramFocusRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function resolveNodeCardAriaLabel(params: {
  readonly semanticZoom: SemanticZoomLevel;
  readonly surnameOrGiven: string;
  readonly compactName: string | undefined;
  readonly displayName: string;
  readonly lifespan: string;
  readonly fullName: string;
}): string {
  const { semanticZoom, surnameOrGiven, compactName, displayName, lifespan, fullName } = params;
  const visibleName =
    semanticZoom === 'overview'
      ? surnameOrGiven
      : semanticZoom === 'compact'
        ? (compactName ?? displayName)
        : displayName;
  return buildAccessibleName([visibleName, lifespan], fullName !== visibleName ? fullName : undefined);
}

const NodeCardMonogram: React.FC<{
  readonly initials: string;
  readonly isSelected: boolean;
  readonly isLit: boolean;
}> = ({ initials, isSelected, isLit }) => (
  // biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative SVG avatar monogram is not focusable
  <g aria-hidden="true" pointerEvents="none">
    <text
      className={`tree-node-card-monogram${isLit ? ' is-lit' : ''}`}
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
  </g>
);

export const DiagramNodeCard: React.FC<{
  readonly node: DiagramPlacedNode;
  readonly displayName: string;
  readonly compactName?: string;
  readonly surnameOrGiven: string;
  readonly lifespan: string;
  readonly thumbUrl: string | null;
  readonly initials: string;
  readonly isSelected: boolean;
  readonly isLit: boolean;
  readonly isAnchor?: boolean;
  readonly isOnKinshipPath?: boolean;
  readonly semanticZoom: SemanticZoomLevel;
  readonly sharedCardClipId?: string;
  readonly sharedAvatarClipId?: string;
  readonly onSelect: (person: Person, fromKeyboard: boolean) => void;
  readonly onFocusRect?: ((rect: DiagramFocusRect) => void) | undefined;
}> = React.memo(
  ({
    node,
    displayName,
    compactName,
    surnameOrGiven,
    lifespan,
    thumbUrl,
    initials,
    isSelected,
    isLit,
    isAnchor = false,
    isOnKinshipPath = false,
    semanticZoom,
    sharedCardClipId,
    sharedAvatarClipId,
    onSelect,
    onFocusRect,
  }) => {
    const { person } = node;
    const [prevThumbUrl, setPrevThumbUrl] = useState(thumbUrl);
    const [thumbFailed, setThumbFailed] = useState(false);
    if (thumbUrl !== prevThumbUrl) {
      setPrevThumbUrl(thumbUrl);
      setThumbFailed(false);
    }
    const showSvgPortrait = Boolean(thumbUrl && !thumbFailed);
    const visuals = resolveNodeCardVisuals({
      isDirect: node.isDirect,
      isSelected,
      isLit,
      isAnchor,
      isOnKinshipPath,
    });
    const safeId = !sharedCardClipId || !sharedAvatarClipId ? person.id.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
    const clipId = sharedAvatarClipId ?? `tree-avatar-clip-${safeId}`;
    const cardClipId = sharedCardClipId ?? `tree-card-clip-${safeId}`;
    const needsLocalCardClip = !sharedCardClipId;
    const needsLocalAvatarClip = !sharedAvatarClipId && semanticZoom === 'detail' && showSvgPortrait;
    const nodeAriaLabel = resolveNodeCardAriaLabel({
      semanticZoom,
      surnameOrGiven,
      compactName,
      displayName,
      lifespan,
      fullName: person.full_name,
    });

    return (
      <g className="tree-node-group" transform={`translate(${node.x}, ${node.y})`}>
        <g
          role="button"
          className={visuals.className}
          data-person-id={person.id}
          data-anchor={visuals.dataAnchor}
          data-kinship-path={visuals.dataKinshipPath}
          tabIndex={0}
          aria-label={nodeAriaLabel}
          aria-pressed={isSelected}
          onFocus={(e) => {
            if (isKeyboardFocusVisible(e.currentTarget)) {
              onFocusRect?.({ x: node.x, y: node.y, width: node.width, height: node.height });
            }
          }}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(person, false);
          }}
          onKeyDown={(e) => {
            handleSvgButtonKeyDown(e, () => {
              onSelect(person, true);
            });
          }}
          onKeyUp={(e) => {
            handleSvgButtonKeyUp(e, () => {
              onSelect(person, true);
            });
          }}
        >
          <title>{person.full_name}</title>
          {(needsLocalCardClip || needsLocalAvatarClip) && (
            <defs>
              {needsLocalCardClip && (
                <clipPath id={cardClipId}>
                  <rect x={2} y={2} width={node.width - 4} height={node.height - 4} rx={2} />
                </clipPath>
              )}
              {needsLocalAvatarClip && (
                <clipPath id={clipId}>
                  <circle cx={24} cy={26} r={13} />
                </clipPath>
              )}
            </defs>
          )}
          <rect
            width={node.width}
            height={node.height}
            rx={4}
            fill={visuals.fill}
            stroke={visuals.stroke}
            strokeWidth={visuals.strokeWidth}
            strokeDasharray={visuals.strokeDasharray}
          />
          <SvgFocusRing shape="rect" x={0} y={0} width={node.width} height={node.height} rx={4} />

          <DiagramNodeCardContent
            node={node}
            semanticZoom={semanticZoom}
            cardClipId={cardClipId}
            clipId={clipId}
            displayName={displayName}
            compactName={compactName}
            surnameOrGiven={surnameOrGiven}
            lifespan={lifespan}
            thumbUrl={thumbUrl}
            showSvgPortrait={showSvgPortrait}
            isSelected={isSelected}
            isLit={isLit}
            primaryTextFill={visuals.primaryTextFill}
            secondaryTextFill={visuals.secondaryTextFill}
            onThumbError={() => {
              setThumbFailed(true);
            }}
          />
        </g>
        {semanticZoom === 'detail' && !showSvgPortrait && (
          <NodeCardMonogram initials={initials} isSelected={isSelected} isLit={isLit} />
        )}
      </g>
    );
  }
);

export const SiblingToggleItem: React.FC<{
  readonly toggle: DiagramSiblingToggle;
  readonly isLit: boolean;
  readonly onToggle: (unionId: string) => void;
  readonly onFocusRect?: ((rect: DiagramFocusRect) => void) | undefined;
}> = React.memo(({ toggle, isLit, onToggle, onFocusRect }) => {
  const toggleLabels = formatUnionOtherChildrenLabel({
    hiddenCount: toggle.hiddenCount,
    totalCollateralCount: toggle.totalCollateralCount,
    visibleChildCount: toggle.visibleChildCount,
    isExpanded: toggle.isExpanded,
    mode: toggle.mode,
  });

  const toggleConnectorPath = resolveStemConnectorPath({
    stemFromX: toggle.stemFromX,
    stemFromY: toggle.stemFromY,
    x: toggle.x,
    y: toggle.y,
    width: toggle.width,
    attachY: Math.round(toggle.y + toggle.height / 2),
  });
  const hitWidth = Math.max(toggle.width, MIN_SVG_TOUCH_TARGET);
  const hitHeight = Math.max(toggle.height, MIN_SVG_TOUCH_TARGET);
  const hitX = (toggle.width - hitWidth) / 2;
  const hitY = (toggle.height - hitHeight) / 2;

  return (
    <g className={`tree-diagram-sibling-toggle${isLit ? ' is-lit' : ''}`}>
      <path
        className={`tree-edge${isLit ? ' is-lit' : ''}`}
        d={toggleConnectorPath}
        fill="none"
        stroke={isLit ? 'var(--accent-primary)' : 'var(--border-control)'}
        strokeWidth="1.2"
        strokeDasharray="3 2"
      />
      <g
        role="button"
        tabIndex={0}
        className={'tree-diagram-sibling-btn'}
        data-sibling-toggle-union-id={toggle.unionId}
        aria-expanded={toggle.isExpanded}
        aria-label={toggleLabels.ariaLabel}
        transform={`translate(${toggle.x}, ${toggle.y})`}
        onFocus={(e) => {
          if (isKeyboardFocusVisible(e.currentTarget)) {
            onFocusRect?.({ x: toggle.x, y: toggle.y, width: toggle.width, height: toggle.height });
          }
        }}
        onClick={(e) => {
          e.stopPropagation();
          onToggle(toggle.unionId);
        }}
        onKeyDown={(e) => {
          handleSvgButtonKeyDown(e, () => {
            onToggle(toggle.unionId);
          });
        }}
        onKeyUp={(e) => {
          handleSvgButtonKeyUp(e, () => {
            onToggle(toggle.unionId);
          });
        }}
      >
        <title>{toggleLabels.ariaLabel}</title>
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
          width={toggle.width}
          height={toggle.height}
          rx={14}
          fill={toggle.isExpanded ? 'var(--accent-primary)' : 'var(--surface-card)'}
          stroke="var(--accent-primary)"
          strokeWidth="1.5"
        />
        <SvgFocusRing shape="rect" x={0} y={0} width={toggle.width} height={toggle.height} rx={14} />
        <text
          x={toggle.width / 2}
          y={toggle.height / 2 + 3.5}
          textAnchor="middle"
          fontSize="10"
          fontWeight="600"
          fontFamily="var(--font-mono)"
          style={TABULAR_NUMS_STYLE}
          paintOrder="stroke fill"
          stroke={toggle.isExpanded ? 'var(--accent-primary)' : 'var(--surface-card)'}
          strokeWidth="2"
          strokeLinejoin="round"
          fill={toggle.isExpanded ? 'var(--text-inverse)' : 'var(--accent-primary)'}
        >
          {toggleLabels.compactLabel}
        </text>
      </g>
    </g>
  );
});
