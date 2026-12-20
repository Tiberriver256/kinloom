import type React from 'react';
import { cx, joinClasses } from '../lib/cx.js';
import controlStyles from '../styles/Controls.module.css';

export const MobileFilterTriggerButton: React.FC<{
  readonly styles: Readonly<Record<string, string>>;
  readonly classPrefix: string;
  readonly triggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly open: boolean;
  readonly activeCount: number;
  readonly controlsId: string;
  readonly onToggle: () => void;
}> = ({ styles, classPrefix, triggerRef, open, activeCount, controlsId, onToggle }) => (
  <button
    ref={triggerRef}
    type="button"
    className={joinClasses(
      cx(controlStyles, 'pill-btn'),
      cx(styles, `${classPrefix}-toggle-btn${open ? ' active' : ''}${activeCount > 0 ? ' has-active' : ''}`)
    )}
    aria-expanded={open}
    aria-controls={controlsId}
    aria-label={activeCount > 0 ? `Filters (${activeCount} active)` : 'Filters'}
    onClick={onToggle}
  >
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path
        d="M2.5 4h11M4.5 8h7M6.5 12h3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
    <span>Filters</span>
    {activeCount > 0 && (
      <span className={cx(styles, `${classPrefix}-badge`)} data-active-count={activeCount} aria-hidden="true">
        {activeCount}
      </span>
    )}
  </button>
);

export const MobileFilterBackdrop: React.FC<{
  readonly open: boolean;
  readonly styles: Readonly<Record<string, string>>;
  readonly classPrefix: string;
  readonly dataAttribute: `data-${string}`;
  readonly onClose: () => void;
}> = ({ open, styles, classPrefix, dataAttribute, onClose }) =>
  open ? (
    <div
      className={cx(styles, `${classPrefix}-backdrop`)}
      {...{ [dataAttribute]: 'true' }}
      aria-hidden="true"
      onMouseDown={(e) => {
        e.preventDefault();
      }}
      onClick={onClose}
    />
  ) : null;

export const MobileFilterSheetHeader: React.FC<{
  readonly styles: Readonly<Record<string, string>>;
  readonly classPrefix: string;
  readonly titleId: string;
  readonly title: string;
  readonly closeButtonRef: React.RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}> = ({ styles, classPrefix, titleId, title, closeButtonRef, onClose }) => (
  <div className={cx(styles, `${classPrefix}-sheet-header`)}>
    <span id={titleId} className={cx(styles, `${classPrefix}-sheet-title`)}>
      {title}
    </span>
    <button
      ref={closeButtonRef}
      type="button"
      className={cx(styles, `${classPrefix}-sheet-close`)}
      onClick={onClose}
    >
      Done
    </button>
  </div>
);
