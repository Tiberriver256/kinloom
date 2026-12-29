import type React from 'react';
import { Suspense } from 'react';
import type { UseMobileFilterDrawerResult } from '../hooks/useMobileFilterDrawer.js';
import { cx, joinClasses } from '../lib/cx.js';
import controlStyles from '../styles/Controls.module.css';
import { lazyImport } from './lazyImport.js';

const LazyDialogFocusTrapEffect = lazyImport(async () => {
  const module = await import('./DialogFocusTrapEffect.js');
  return { default: module.DialogFocusTrapEffect };
});

const preventMouseDown = (e: React.MouseEvent): void => {
  e.preventDefault();
};

export const MobileFilterTriggerButton: React.FC<{
  readonly drawer: Pick<UseMobileFilterDrawerResult, 'open' | 'cls' | 'triggerRef' | 'panelId'>;
  readonly activeCount: number;
  readonly onToggle: () => void;
}> = ({ drawer, activeCount, onToggle }) => (
  <button
    ref={drawer.triggerRef}
    type="button"
    className={joinClasses(
      cx(controlStyles, 'pill-btn'),
      drawer.cls('toggle-btn', drawer.open && 'active', activeCount > 0 && 'has-active')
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
      <span className={drawer.cls('badge')} data-active-count={activeCount} aria-hidden="true">
        {activeCount}
      </span>
    )}
  </button>
);

export const MobileFilterBackdrop: React.FC<{
  readonly drawer: Pick<UseMobileFilterDrawerResult, 'open' | 'cls' | 'backdropAttr' | 'close'> &
    Partial<Pick<UseMobileFilterDrawerResult, 'dialogRef' | 'closeRef'>>;
}> = ({ drawer }) =>
  drawer.open ? (
    <>
      {drawer.dialogRef && (
        <Suspense fallback={null}>
          <LazyDialogFocusTrapEffect
            open={drawer.open}
            onClose={drawer.close}
            containerRef={drawer.dialogRef}
            {...(drawer.closeRef ? { initialFocusRef: drawer.closeRef } : {})}
          />
        </Suspense>
      )}
      <div
        className={drawer.cls('backdrop')}
        {...{ [drawer.backdropAttr]: 'true' }}
        aria-hidden="true"
        onMouseDown={preventMouseDown}
        onClick={drawer.close}
      />
    </>
  ) : null;

export const MobileFilterSheetHeader: React.FC<{
  readonly drawer: Pick<UseMobileFilterDrawerResult, 'cls' | 'titleId' | 'closeRef' | 'closeAndFocus'>;
  readonly title: string;
}> = ({ drawer, title }) => (
  <div className={drawer.cls('sheet-header')}>
    <span id={drawer.titleId} className={drawer.cls('sheet-title')}>
      {title}
    </span>
    <button
      ref={drawer.closeRef}
      type="button"
      className={drawer.cls('sheet-close')}
      onClick={drawer.closeAndFocus}
    >
      Done
    </button>
  </div>
);
