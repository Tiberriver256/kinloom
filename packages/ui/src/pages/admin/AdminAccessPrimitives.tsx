import type React from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiFormStyles from '../../components/wiki/WikiForms.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import navStyles from './AdminNavShell.module.css';

export interface CopyStateIconProps {
  readonly copied: boolean;
}

export const CopyStateIcon: React.FC<CopyStateIconProps> = ({ copied }) => (
  <svg
    className={cx(navStyles, 'admin-copy-icon')}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={copied ? '1.8' : '1.5'}
    aria-hidden="true"
  >
    {copied ? (
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
    ) : (
      <>
        <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
        <path d="M10.5 5.5V3.5A1 1 0 0 0 9.5 2.5h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
      </>
    )}
  </svg>
);

export interface RevocableStatusBadgeProps {
  readonly revoked: boolean;
  readonly expired?: boolean | undefined;
}

export const RevocableStatusBadge: React.FC<RevocableStatusBadgeProps> = ({ revoked, expired = false }) => {
  const badgeClass = revoked
    ? 'wiki-badge wiki-badge-conflict'
    : expired
      ? 'wiki-badge wiki-badge-memory'
      : 'wiki-badge wiki-badge-cited';
  const label = revoked ? 'Revoked' : expired ? 'Expired' : 'Active';

  return (
    <span className={joinClasses(cx(wikiChromeStyles, badgeClass), cx(navStyles, 'admin-nowrap-chip'))}>
      {label}
    </span>
  );
};

export interface AdminConfirmStackProps {
  readonly consequence: string;
  readonly confirmLabel: string;
  readonly disabled: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export const AdminConfirmStack: React.FC<AdminConfirmStackProps> = ({
  consequence,
  confirmLabel,
  disabled,
  onConfirm,
  onCancel,
}) => (
  <div className={cx(navStyles, 'admin-confirm-stack')}>
    <span className={cx(navStyles, 'admin-confirm-consequence')}>{consequence}</span>
    <div className={cx(navStyles, 'admin-action-cluster')}>
      <button
        type="button"
        className={joinClasses(cx(controlStyles, 'pill-btn'), cx(wikiFormStyles, 'wiki-danger-btn'))}
        disabled={disabled}
        onClick={onConfirm}
      >
        {confirmLabel}
      </button>
      <button
        type="button"
        className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
        disabled={disabled}
        onClick={onCancel}
      >
        Cancel
      </button>
    </div>
  </div>
);

export interface AdminTableRegionProps {
  readonly labelledBy: string;
  readonly children: React.ReactNode;
}

export const AdminTableRegion: React.FC<AdminTableRegionProps> = ({ labelledBy, children }) => (
  <div
    // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-scrollable responsive table region per WCAG
    tabIndex={0}
    role="region"
    aria-labelledby={labelledBy}
    className={cx(navStyles, 'admin-table-wrap')}
  >
    <table className={cx(navStyles, 'admin-table')}>{children}</table>
  </div>
);
