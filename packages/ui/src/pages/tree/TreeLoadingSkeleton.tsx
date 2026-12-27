import type React from 'react';
import canvasSurfaceStyles from '../../components/CanvasSurfacePrimitives.module.css';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import type { TreeViewSurface } from '../../lib/archivalTreeModel.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { formatTreeLabelWithSuffix, KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import treePageStyles from '../TreePage.module.css';

const TIER_1_KEYS = ['g1-0', 'g1-1'] as const;
const TIER_2_KEYS = ['g2-0', 'g2-1', 'g2-2'] as const;
const TIER_3_KEYS = ['g3-0', 'g3-1'] as const;
const CONTROL_KEYS = ['ctrl-0', 'ctrl-1', 'ctrl-2', 'ctrl-3'] as const;

const SkeletonCard: React.FC = () => (
  <div className={cx(treePageStyles, 'tree-skeleton-card')}>
    <span className={cx(treePageStyles, 'tree-skeleton-avatar')} />
    <span className={cx(treePageStyles, 'tree-skeleton-lines')}>
      <span className={cx(treePageStyles, 'tree-skeleton-line')} />
      <span className={cx(treePageStyles, 'tree-skeleton-line tree-skeleton-line-short')} />
    </span>
  </div>
);

export interface TreeLoadingSkeletonProps {
  readonly surface: TreeViewSurface;
  readonly activeBranchLabel: string;
}

export const TreeLoadingSkeleton: React.FC<TreeLoadingSkeletonProps> = ({ surface, activeBranchLabel }) => (
  <div className={cx(treePageStyles, `tree-shell tree-shell-${surface}`)}>
    <ExplorerTopBar />
    <main
      id="main-content"
      className={joinClasses(
        cx(canvasSurfaceStyles, 'tree-page'),
        cx(treePageStyles, `tree-page-${surface} tree-loading-main`)
      )}
      data-surface={surface}
      aria-busy="true"
    >
      <h1 className={cx(canvasSurfaceStyles, 'canvas-sr-heading')}>
        {formatTreeLabelWithSuffix(
          activeBranchLabel,
          surface === 'fan'
            ? KINLOOM_VOCABULARY.tree.fanPageTitleSuffix
            : KINLOOM_VOCABULARY.tree.pageTitleSuffix
        )}
      </h1>
      <output className={cx(canvasSurfaceStyles, 'canvas-sr-heading')} aria-live="polite">
        {KINLOOM_VOCABULARY.tree.loading}
      </output>
      <div className={cx(treePageStyles, 'tree-loading-skeleton')} aria-hidden="true">
        <div className={cx(treePageStyles, 'tree-skeleton-toolbar')}>
          <div className={cx(treePageStyles, 'tree-skeleton-toolbar-group')}>
            <span className={cx(treePageStyles, 'tree-skeleton-pill')} />
            <span className={cx(treePageStyles, 'tree-skeleton-pill')} />
          </div>
          <span className={cx(treePageStyles, 'tree-skeleton-pill tree-skeleton-pill-wide')} />
        </div>

        <div className={cx(treePageStyles, 'tree-skeleton-stage')}>
          <div className={cx(treePageStyles, 'tree-skeleton-tier')}>
            {TIER_1_KEYS.map((key) => (
              <SkeletonCard key={key} />
            ))}
          </div>
          <div className={cx(treePageStyles, 'tree-skeleton-connector')} />
          <div className={cx(treePageStyles, 'tree-skeleton-tier')}>
            {TIER_2_KEYS.map((key) => (
              <SkeletonCard key={key} />
            ))}
          </div>
          <div className={cx(treePageStyles, 'tree-skeleton-connector')} />
          <div className={cx(treePageStyles, 'tree-skeleton-tier')}>
            {TIER_3_KEYS.map((key) => (
              <SkeletonCard key={key} />
            ))}
          </div>
        </div>

        {surface === 'diagram' && (
          <>
            <div className={cx(treePageStyles, 'tree-skeleton-minimap')}>
              <span className={cx(treePageStyles, 'tree-skeleton-line tree-skeleton-line-short')} />
              <span className={cx(treePageStyles, 'tree-skeleton-minimap-body')} />
            </div>
            <div className={cx(treePageStyles, 'tree-skeleton-controls')}>
              {CONTROL_KEYS.map((key) => (
                <span key={key} className={cx(treePageStyles, 'tree-skeleton-control-btn')} />
              ))}
            </div>
          </>
        )}
      </div>
    </main>
  </div>
);
