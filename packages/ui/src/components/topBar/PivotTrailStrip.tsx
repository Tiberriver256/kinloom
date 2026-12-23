import React from 'react';
import { Link } from 'react-router-dom';
import { cx } from '../../lib/cx.js';
import topBarStyles from '../ExplorerTopBar.module.css';

export interface PivotTrailStripProps {
  readonly pivotTrail: readonly { slug: string; name: string }[];
  readonly pathname: string;
}

export const PivotTrailStrip: React.FC<PivotTrailStripProps> = ({ pivotTrail, pathname }) => {
  if (pivotTrail.length <= 1 || !pathname.startsWith('/person/')) {
    return null;
  }
  return (
    <div className={cx(topBarStyles, 'topbar-right')}>
      <nav className={cx(topBarStyles, 'breadcrumb-strip')} aria-label="Recent pivot trail">
        <span>Trail:</span>
        {pivotTrail.slice(-3).map((c, idx) => (
          <React.Fragment key={c.slug}>
            {idx > 0 && <span>→</span>}
            <Link to={`/person/${c.slug}`}>{c.name}</Link>
          </React.Fragment>
        ))}
      </nav>
    </div>
  );
};
