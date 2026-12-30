import type React from 'react';
import { useId, useState } from 'react';
import { cx } from '../../lib/cx.js';
import { getTreeColorModeLabel, type TreeColorLegendItem } from '../../lib/tree/treeColorOverlays.js';
import type { TreeColorMode, TreeViewSurface } from '../../lib/tree/types.js';
import legendStyles from './TreeColorLegend.module.css';

export interface TreeColorLegendProps {
  readonly surface: TreeViewSurface;
  readonly colorMode: TreeColorMode;
  readonly colorItems: readonly TreeColorLegendItem[];
  readonly showResearchClues: boolean;
  readonly clueItems: readonly TreeColorLegendItem[];
  readonly activeFilterKey: string | null;
  readonly onToggleFilterKey: (key: string) => void;
  readonly onClearFilter: () => void;
}

function LegendItemButton({
  item,
  activeFilterKey,
  onToggleFilterKey,
}: {
  readonly item: TreeColorLegendItem;
  readonly activeFilterKey: string | null;
  readonly onToggleFilterKey: (key: string) => void;
}) {
  const isActive = activeFilterKey === item.key;
  const isInactive = activeFilterKey !== null && !isActive;

  return (
    <button
      type="button"
      className={cx(
        legendStyles,
        `tree-color-legend-item${isActive ? ' is-active' : ''}${isInactive ? ' is-inactive' : ''}`
      )}
      aria-pressed={isActive}
      data-legend-key={item.key}
      onClick={() => {
        onToggleFilterKey(item.key);
      }}
    >
      <span className={cx(legendStyles, 'tree-color-legend-item-main')}>
        <span
          className={cx(legendStyles, 'tree-color-legend-swatch')}
          aria-hidden="true"
          style={{
            backgroundColor: item.style.badgeBg,
            borderColor: item.style.stroke,
            color: item.style.badgeFg,
          }}
        >
          {item.symbol}
        </span>
        <span className={cx(legendStyles, 'tree-color-legend-label')}>{item.label}</span>
      </span>
      <span className={cx(legendStyles, 'tree-color-legend-count')}>{item.count}</span>
    </button>
  );
}

export const TreeColorLegend: React.FC<TreeColorLegendProps> = ({
  surface,
  colorMode,
  colorItems,
  showResearchClues,
  clueItems,
  activeFilterKey,
  onToggleFilterKey,
  onClearFilter,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const bodyId = useId();
  const hasColorOverlay = colorMode !== 'branch';

  if (!hasColorOverlay && !showResearchClues) {
    return null;
  }

  const title = hasColorOverlay ? `Color: ${getTreeColorModeLabel(colorMode)}` : 'Research clues';

  return (
    <aside
      className={cx(
        legendStyles,
        `tree-color-legend tree-color-legend-${surface}${collapsed ? ' is-collapsed' : ''}`
      )}
      aria-label={surface === 'fan' ? 'Fan chart color legend' : 'Family tree color legend'}
    >
      <div className={cx(legendStyles, 'tree-color-legend-header')}>
        <span className={cx(legendStyles, 'tree-color-legend-title')}>{title}</span>
        <div className={cx(legendStyles, 'tree-color-legend-actions')}>
          {activeFilterKey !== null && (
            <button
              type="button"
              className={cx(legendStyles, 'tree-color-legend-btn')}
              onClick={onClearFilter}
            >
              Clear filter
            </button>
          )}
          <button
            type="button"
            className={cx(legendStyles, 'tree-color-legend-btn')}
            aria-expanded={!collapsed}
            aria-controls={bodyId}
            onClick={() => {
              setCollapsed((prev) => !prev);
            }}
          >
            {collapsed ? 'Legend' : 'Hide'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div id={bodyId} className={cx(legendStyles, 'tree-color-legend-body')}>
          {hasColorOverlay && colorItems.length > 0 && (
            <div className={cx(legendStyles, 'tree-color-legend-section')}>
              <div className={cx(legendStyles, 'tree-color-legend-list')}>
                {colorItems.map((item) => (
                  <LegendItemButton
                    key={item.key}
                    item={item}
                    activeFilterKey={activeFilterKey}
                    onToggleFilterKey={onToggleFilterKey}
                  />
                ))}
              </div>
            </div>
          )}

          {showResearchClues && (
            <div className={cx(legendStyles, 'tree-color-legend-section')}>
              {hasColorOverlay && (
                <span className={cx(legendStyles, 'tree-color-legend-section-label')}>Research clues</span>
              )}
              {clueItems.length > 0 ? (
                <div className={cx(legendStyles, 'tree-color-legend-list')}>
                  {clueItems.map((item) => (
                    <LegendItemButton
                      key={item.key}
                      item={item}
                      activeFilterKey={activeFilterKey}
                      onToggleFilterKey={onToggleFilterKey}
                    />
                  ))}
                </div>
              ) : (
                <p className={cx(legendStyles, 'tree-color-legend-empty')}>
                  All visible people are documented.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
