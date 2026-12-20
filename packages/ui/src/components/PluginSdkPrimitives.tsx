import type React from 'react';
import { useId } from 'react';
import { Link } from 'react-router-dom';
import { cx, joinClasses } from '../lib/cx.js';
import layoutStyles from '../styles/Layout.module.css';
import topBarStyles from './ExplorerTopBar.module.css';
import footerStyles from './KinloomFooter.module.css';
import sdkStyles from './PluginSdkPrimitives.module.css';
import wikiChromeStyles from './wiki/WikiChrome.module.css';
import wikiPanelStyles from './wiki/WikiPanels.module.css';

export interface PluginAdminPanelProps {
  readonly heading: React.ReactNode;
  readonly headingId?: string | undefined;
  readonly subtitle?: React.ReactNode | undefined;
  readonly headerActions?: React.ReactNode | undefined;
  readonly className?: string | undefined;
  readonly dataTestId?: string | undefined;
  readonly children: React.ReactNode;
}

export const PluginAdminPanel: React.FC<PluginAdminPanelProps> = ({
  heading,
  headingId,
  subtitle,
  headerActions,
  className,
  dataTestId,
  children,
}) => {
  const autoId = useId();
  const resolvedHeadingId = headingId ?? `${autoId}-heading`;

  return (
    <section
      className={joinClasses(
        cx(layoutStyles, 'place-map-box'),
        cx(sdkStyles, 'plugin-admin-panel'),
        className
      )}
      aria-labelledby={resolvedHeadingId}
      data-testid={dataTestId}
    >
      <div className={cx(sdkStyles, 'plugin-admin-header')}>
        <div className={cx(sdkStyles, 'plugin-admin-header-copy')}>
          <h2 id={resolvedHeadingId} className={cx(wikiPanelStyles, 'wiki-section-title')}>
            {heading}
          </h2>
          {subtitle !== undefined && <p className={cx(sdkStyles, 'plugin-admin-subtitle')}>{subtitle}</p>}
        </div>
        {headerActions !== undefined && (
          <div className={cx(sdkStyles, 'plugin-admin-header-actions')}>{headerActions}</div>
        )}
      </div>
      {children}
    </section>
  );
};

export interface PluginAdminFieldsetProps {
  readonly legend: React.ReactNode;
  readonly description?: React.ReactNode | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: React.ReactNode;
}

export const PluginAdminFieldset: React.FC<PluginAdminFieldsetProps> = ({
  legend,
  description,
  disabled,
  className,
  children,
}) => (
  <fieldset className={joinClasses(cx(sdkStyles, 'plugin-admin-fieldset'), className)} disabled={disabled}>
    <legend className={cx(sdkStyles, 'plugin-admin-legend')}>{legend}</legend>
    {description !== undefined && (
      <p className={cx(sdkStyles, 'plugin-admin-fieldset-desc')}>{description}</p>
    )}
    {children}
  </fieldset>
);

export type PluginAdminFeedbackTone = 'info' | 'success' | 'error';

export interface PluginAdminFeedbackBannerProps {
  readonly tone?: PluginAdminFeedbackTone | undefined;
  readonly role?: 'status' | 'alert' | undefined;
  readonly className?: string | undefined;
  readonly dataTestId?: string | undefined;
  readonly children: React.ReactNode;
}

export const PluginAdminFeedbackBanner: React.FC<PluginAdminFeedbackBannerProps> = ({
  tone = 'info',
  role,
  className,
  dataTestId,
  children,
}) => {
  const resolvedRole = role ?? (tone === 'error' ? 'alert' : 'status');
  const toneClass = tone === 'error' ? 'is-error' : tone === 'success' ? 'is-success' : '';
  return (
    <div
      className={joinClasses(cx(wikiPanelStyles, `wiki-status-banner ${toneClass}`.trim()), className)}
      role={resolvedRole}
      data-testid={dataTestId}
    >
      {children}
    </div>
  );
};

export interface PluginKpiItem {
  readonly key?: string | undefined;
  readonly label: React.ReactNode;
  readonly value: React.ReactNode;
  readonly meta?: React.ReactNode | undefined;
  readonly valueTestId?: string | undefined;
  readonly translateValue?: 'yes' | 'no' | undefined;
}

export interface PluginKpiGridProps {
  readonly items: readonly PluginKpiItem[];
  readonly className?: string | undefined;
  readonly dataTestId?: string | undefined;
}

export const PluginKpiGrid: React.FC<PluginKpiGridProps> = ({ items, className, dataTestId }) => {
  const keyedItems = items.map((item, position) => ({
    item,
    itemKey:
      item.key ?? item.valueTestId ?? (typeof item.label === 'string' ? item.label : `kpi-${position}`),
  }));
  return (
    <div className={joinClasses(cx(sdkStyles, 'plugin-kpi-grid'), className)} data-testid={dataTestId}>
      {keyedItems.map(({ item, itemKey }) => (
        <div key={itemKey} className={cx(sdkStyles, 'plugin-kpi-card')}>
          <span className={cx(sdkStyles, 'plugin-kpi-label')}>{item.label}</span>
          <span
            className={cx(sdkStyles, 'plugin-kpi-value')}
            data-testid={item.valueTestId}
            translate={item.translateValue ?? 'no'}
          >
            {item.value}
          </span>
          {item.meta !== undefined && <span className={cx(sdkStyles, 'plugin-kpi-meta')}>{item.meta}</span>}
        </div>
      ))}
    </div>
  );
};

export interface PluginTopBarNavLinkProps {
  readonly to: string;
  readonly active?: boolean | undefined;
  readonly variant?: 'desktop' | 'mobile' | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly className?: string | undefined;
  readonly dataTestId?: string | undefined;
  readonly children: React.ReactNode;
}

export const PluginTopBarNavLink: React.FC<PluginTopBarNavLinkProps> = ({
  to,
  active = false,
  variant = 'desktop',
  icon,
  className,
  dataTestId,
  children,
}) => {
  if (variant === 'mobile') {
    return (
      <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
        <Link
          to={to}
          className={joinClasses(
            cx(wikiChromeStyles, 'topbar-account-item'),
            active ? 'active' : '',
            className
          )}
          aria-current={active ? 'page' : undefined}
          data-testid={dataTestId}
        >
          {icon}
          {children}
        </Link>
      </li>
    );
  }

  return (
    <Link
      to={to}
      className={joinClasses(cx(topBarStyles, `nav-pill ${active ? 'active' : ''}`.trim()), className)}
      aria-current={active ? 'page' : undefined}
      data-testid={dataTestId}
    >
      {icon}
      {children}
    </Link>
  );
};

export interface PluginFooterLinkProps {
  readonly to: string;
  readonly active?: boolean | undefined;
  readonly external?: boolean | undefined;
  readonly className?: string | undefined;
  readonly dataTestId?: string | undefined;
  readonly children: React.ReactNode;
}

export const PluginFooterLink: React.FC<PluginFooterLinkProps> = ({
  to,
  active = false,
  external = false,
  className,
  dataTestId,
  children,
}) => {
  const linkClass = joinClasses(cx(footerStyles, 'kinloom-footer-link'), className);
  if (external) {
    return (
      <a href={to} className={linkClass} aria-current={active ? 'page' : undefined} data-testid={dataTestId}>
        {children}
      </a>
    );
  }
  return (
    <Link to={to} className={linkClass} aria-current={active ? 'page' : undefined} data-testid={dataTestId}>
      {children}
    </Link>
  );
};
