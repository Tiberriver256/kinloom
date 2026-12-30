import type React from 'react';
import { cx, joinClasses } from '../../lib/cx.js';
import type { TreeKinshipPathHighlight } from '../../lib/tree/treeKinshipPath.js';
import controlStyles from '../../styles/Controls.module.css';
import bannerStyles from './TreeKinshipPathBanner.module.css';

export interface TreeKinshipPathBannerProps {
  readonly kinshipPath: TreeKinshipPathHighlight;
  readonly onClearPath: () => void;
}

export const TreeKinshipPathBanner: React.FC<TreeKinshipPathBannerProps> = ({ kinshipPath, onClearPath }) => {
  const firstPerson = kinshipPath.people[0];
  const lastPerson = kinshipPath.people.at(-1);
  if (!firstPerson || !lastPerson) {
    return null;
  }

  const fullTrail = kinshipPath.people.map((person) => person.full_name).join(' → ');

  return (
    <section
      className={cx(bannerStyles, 'tree-kinship-path-banner')}
      aria-label="Highlighted kinship path"
      data-testid="tree-kinship-path-banner"
    >
      <div className={cx(bannerStyles, 'tree-kinship-path-copy')} title={fullTrail}>
        <span className={cx(bannerStyles, 'tree-kinship-path-badge')}>Kinship path</span>
        <span className={cx(bannerStyles, 'tree-kinship-path-endpoints')}>
          {firstPerson.full_name} → {lastPerson.full_name}
        </span>
        <span className={cx(bannerStyles, 'tree-kinship-path-count')}>
          ({kinshipPath.people.length} people)
        </span>
      </div>
      <button
        type="button"
        className={joinClasses(
          cx(controlStyles, 'pill-btn'),
          cx(bannerStyles, 'tree-kinship-path-clear-btn')
        )}
        onClick={onClearPath}
      >
        Clear Path
      </button>
    </section>
  );
};
