import type React from 'react';
import { cx, joinClasses } from '../lib/cx.js';
import layoutStyles from '../styles/Layout.module.css';
import atomStyles from './Atoms.module.css';
import mediaGalleryStyles from './MediaGallery.module.css';
import milestoneStyles from './MilestoneStoryCard.module.css';

export type ArchivalDensity = 'default' | 'compact';

export interface ArchivalPageShellProps extends React.HTMLAttributes<HTMLElement> {
  /** Use `'wide'` for 1180px folio/index pages and `'standard'` (default) for 1100px reading pages. */
  readonly variant?: 'standard' | 'wide';
  /** Use `'compact'` for secondary and plugin entry pages to match `/places` and `/changes` header rhythm. */
  readonly density?: ArchivalDensity;
}

export const ArchivalPageShell: React.FC<ArchivalPageShellProps> = ({
  variant = 'standard',
  density = 'default',
  id = 'main-content',
  tabIndex = -1,
  className,
  children,
  ...rest
}) => (
  <main
    id={id}
    tabIndex={tabIndex}
    className={joinClasses(
      cx(
        layoutStyles,
        variant === 'wide' ? 'index-page' : 'place-page',
        density === 'compact' && 'page-compact'
      ),
      className
    )}
    {...rest}
  >
    {children}
  </main>
);

export interface ArchivalBannerProps extends React.HTMLAttributes<HTMLElement> {
  /** Use `'compact'` to tighten vertical spacing and heading scale for entry routes. */
  readonly density?: ArchivalDensity;
}

export const ArchivalBanner: React.FC<ArchivalBannerProps> = ({
  density = 'default',
  className,
  children,
  ...rest
}) => (
  <section
    className={joinClasses(
      cx(layoutStyles, 'wire-banner', density === 'compact' && 'wire-banner-compact'),
      className
    )}
    {...rest}
  >
    {children}
  </section>
);

export type ArchivalMetricsProps = React.HTMLAttributes<HTMLDivElement>;

export const ArchivalMetrics: React.FC<ArchivalMetricsProps> = ({ className, children, ...rest }) => (
  <div className={joinClasses(cx(atomStyles, 'folio-metrics'), className)} {...rest}>
    {children}
  </div>
);

export type ArchivalSectionProps = React.HTMLAttributes<HTMLElement>;

export const ArchivalSection: React.FC<ArchivalSectionProps> = ({ className, children, ...rest }) => (
  <section className={joinClasses(cx(layoutStyles, 'place-map-box'), className)} {...rest}>
    {children}
  </section>
);

export type ArchivalMediaGridProps = React.HTMLAttributes<HTMLDivElement>;

export const ArchivalMediaGrid: React.FC<ArchivalMediaGridProps> = ({ className, children, ...rest }) => (
  <div className={joinClasses(cx(mediaGalleryStyles, 'person-media-grid'), className)} {...rest}>
    {children}
  </div>
);

export type ArchivalStoryCardProps = React.HTMLAttributes<HTMLElement>;

export const ArchivalStoryCard: React.FC<ArchivalStoryCardProps> = ({ className, children, ...rest }) => (
  <article className={joinClasses(cx(milestoneStyles, 'story-card'), className)} {...rest}>
    {children}
  </article>
);
