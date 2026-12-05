import { CHANGE_KIND_LABELS, type ChangeKind } from '@kinloom/core/changesets';
import type React from 'react';
import { cx } from '../../lib/cx.js';
import styles from './ChangeKindBadge.module.css';

export interface ChangeKindBadgeProps {
  readonly kind: ChangeKind;
  readonly className?: string | undefined;
}

function renderKindIcon(kind: ChangeKind): React.ReactNode {
  switch (kind) {
    case 'addition':
      return (
        <>
          <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.4" />
          <path d="M8 5.2V10.8M5.2 8H10.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </>
      );
    case 'story':
      return (
        <>
          <path
            d="M3 4.2C3 3.5 3.6 3 4.3 3H7.4C7.7 3 8 3.3 8 3.6V12.5C8 12.1 7.6 11.8 7.2 11.8H3.8C3.4 11.8 3 11.4 3 11V4.2Z"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <path
            d="M13 4.2C13 3.5 12.4 3 11.7 3H8.6C8.3 3 8 3.3 8 3.6V12.5C8 12.1 8.4 11.8 8.8 11.8H12.2C12.6 11.8 13 11.4 13 11V4.2Z"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
        </>
      );
    case 'research':
      return (
        <>
          <circle cx="7.2" cy="7.2" r="4.3" stroke="currentColor" strokeWidth="1.4" />
          <path d="M10.5 10.5L13.5 13.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </>
      );
    case 'fix':
      return (
        <>
          <path
            d="M3.2 12.8L5.7 12.1L12.3 5.5C12.8 5 12.8 4.2 12.3 3.7L12.2 3.6C11.7 3.1 10.9 3.1 10.4 3.6L3.8 10.2L3.2 12.8Z"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <path d="M9.4 4.6L11.3 6.5" stroke="currentColor" strokeWidth="1.35" />
        </>
      );
    case 'chore':
      return (
        <>
          <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
          <path
            d="M8 2.4V4M8 12V13.6M2.4 8H4M12 8H13.6M4.1 4.1L5.2 5.2M10.8 10.8L11.9 11.9M11.9 4.1L10.8 5.2M5.2 10.8L4.1 11.9"
            stroke="currentColor"
            strokeWidth="1.35"
            strokeLinecap="round"
          />
        </>
      );
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/**
 * WCAG 1.4.1 compliant archival change category badge (icon + plain-English label + semantic token).
 */
export const ChangeKindBadge: React.FC<ChangeKindBadgeProps> = ({ kind, className }) => {
  const label = CHANGE_KIND_LABELS[kind];
  return (
    <span
      data-change-kind={kind}
      className={cx(styles, `change-kind-badge kind-${kind}${className ? ` ${className}` : ''}`)}
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className={cx(styles, 'change-kind-icon')}
      >
        {renderKindIcon(kind)}
      </svg>
      <span>{label}</span>
    </span>
  );
};
