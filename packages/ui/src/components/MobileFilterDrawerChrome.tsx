import type React from 'react';
import type { UseMobileFilterDrawerResult } from '../hooks/useMobileFilterDrawer.js';
import { cx, joinClasses } from '../lib/cx.js';
import controlStyles from '../styles/Controls.module.css';

const preventMouseDown = (e: React.MouseEvent): void => {
  e.preventDefault();
};

export const MobileFilterTriggerButton: React.FC<{
  readonly styles: Readonly<Record<string, string>>;
  readonly prefix: string;
  readonly drawer: Pick<UseMobileFilterDrawerResult, 'open' | 'triggerRef' | 'panelId'>;
  readonly activeCount: number;
  readonly onToggle: () => void;
}> = ({ styles, prefix, drawer, activeCount, onToggle }) => (
  <button
    ref={drawer.triggerRef}
    type="button"
    className={joinClasses(
      cx(controlStyles, 'pill-btn'),
      cx(styles, `${prefix}-toggle-btn${drawer.open ? ' active' : ''}${activeCount > 0 ? ' has-active' : ''}`)
    )}
    aria-expanded={drawer.open}
    aria-controls={drawer.panelId}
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
      <span className={cx(styles, `${prefix}-badge`)} data-active-count={activeCount} aria-hidden="true">
        {activeCount}
      </span>
    )}
  </button>
);

export const MobileFilterBackdrop: React.FC<{
  readonly styles: Readonly<Record<string, string>>;
  readonly prefix: string;
  readonly drawer: Pick<UseMobileFilterDrawerResult, 'open' | 'backdropDataAttribute' | 'close'>;
}> = ({ styles, prefix, drawer }) =>
  drawer.open ? (
    <div
      className={cx(styles, `${prefix}-backdrop`)}
      {...{ [drawer.backdropDataAttribute]: 'true' }}
      aria-hidden="true"
      onMouseDown={preventMouseDown}
      onClick={drawer.close}
    />
  ) : null;

export const MobileFilterSheetHeader: React.FC<{
  readonly styles: Readonly<Record<string, string>>;
  readonly prefix: string;
  readonly drawer: Pick<UseMobileFilterDrawerResult, 'titleId' | 'closeButtonRef' | 'closeAndRestoreFocus'>;
  readonly title: string;
}> = ({ styles, prefix, drawer, title }) => (
  <div className={cx(styles, `${prefix}-sheet-header`)}>
    <span id={drawer.titleId} className={cx(styles, `${prefix}-sheet-title`)}>
      {title}
    </span>
    <button
      ref={drawer.closeButtonRef}
      type="button"
      className={cx(styles, `${prefix}-sheet-close`)}
      onClick={drawer.closeAndRestoreFocus}
    >
      Done
    </button>
  </div>
);
