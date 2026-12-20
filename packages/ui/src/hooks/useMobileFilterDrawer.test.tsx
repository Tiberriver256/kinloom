/** @vitest-environment jsdom */
import type React from 'react';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import {
  MobileFilterBackdrop,
  MobileFilterSheetHeader,
  MobileFilterTriggerButton,
} from '../components/MobileFilterDrawerChrome.js';
import { useMobileFilterDrawer } from './useMobileFilterDrawer.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MOCK_STYLES: Readonly<Record<string, string>> = {};

interface DrawerHarnessProps {
  readonly activeCount?: number;
  readonly attachDialogRef?: boolean;
}

const DrawerHarness: React.FC<DrawerHarnessProps> = ({ activeCount = 0, attachDialogRef = true }) => {
  const [open, setOpen] = useState(false);
  const {
    panelId,
    titleId,
    shellRef,
    triggerRef,
    closeButtonRef,
    dialogRef,
    dialogProps,
    closeAndRestoreFocus,
  } = useMobileFilterDrawer({
    open,
    onClose: () => {
      setOpen(false);
    },
    backdropDataAttribute: 'data-test-filters-backdrop',
  });

  return (
    <div>
      <button type="button" data-testid="outside-btn">
        Outside
      </button>
      <MobileFilterBackdrop
        open={open}
        styles={MOCK_STYLES}
        classPrefix="test-filters"
        dataAttribute="data-test-filters-backdrop"
        onClose={() => {
          setOpen(false);
        }}
      />
      <div ref={shellRef} data-testid="drawer-shell">
        <MobileFilterTriggerButton
          styles={MOCK_STYLES}
          classPrefix="test-filters"
          triggerRef={triggerRef}
          open={open}
          activeCount={activeCount}
          controlsId={panelId}
          onToggle={() => {
            setOpen((prev) => !prev);
          }}
        />
        <div
          ref={attachDialogRef ? dialogRef : undefined}
          id={panelId}
          data-testid="drawer-panel"
          {...dialogProps}
        >
          <MobileFilterSheetHeader
            styles={MOCK_STYLES}
            classPrefix="test-filters"
            titleId={titleId}
            title="Filter items"
            closeButtonRef={closeButtonRef}
            onClose={closeAndRestoreFocus}
          />
          <button type="button" data-testid="inside-btn">
            Inside control
          </button>
        </div>
      </div>
    </div>
  );
};

function mountHarness(element: React.ReactElement): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('useMobileFilterDrawer', () => {
  it('locks scroll at <= 768px, restores prior overflow on resize past 768px, and clears dialog ARIA props', () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
    document.documentElement.style.overflow = 'auto';
    document.body.style.overflow = 'scroll';

    const { container, unmount } = mountHarness(<DrawerHarness activeCount={2} />);
    try {
      const trigger = container.querySelector<HTMLButtonElement>('.test-filters-toggle-btn');
      const panel = container.querySelector<HTMLDivElement>('[data-testid="drawer-panel"]');
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');
      expect(trigger?.getAttribute('aria-label')).toBe('Filters (2 active)');
      expect(trigger?.querySelector('.test-filters-badge')?.textContent).toBe('2');
      expect(panel?.getAttribute('role')).toBeNull();
      expect(panel?.getAttribute('aria-modal')).toBeNull();
      expect(container.querySelector('[data-test-filters-backdrop="true"]')).toBeNull();

      act(() => {
        trigger?.click();
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('true');
      expect(panel?.getAttribute('role')).toBe('dialog');
      expect(panel?.getAttribute('aria-modal')).toBe('true');
      expect(panel?.getAttribute('aria-labelledby')).toBe(`${panel?.id}-title`);
      expect(container.querySelector('[data-test-filters-backdrop="true"]')).not.toBeNull();
      expect(document.documentElement.style.overflow).toBe('hidden');
      expect(document.body.style.overflow).toBe('hidden');

      // Resizing within <= 768px keeps scroll locked and drawer open
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 768 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('true');
      expect(document.documentElement.style.overflow).toBe('hidden');

      // Resizing past 768px closes drawer, unlocks scroll to previous overflow values, and clears ARIA props
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');
      expect(panel?.getAttribute('role')).toBeNull();
      expect(panel?.getAttribute('aria-modal')).toBeNull();
      expect(container.querySelector('[data-test-filters-backdrop="true"]')).toBeNull();
      expect(document.documentElement.style.overflow).toBe('auto');
      expect(document.body.style.overflow).toBe('scroll');
    } finally {
      unmount();
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: originalWidth,
      });
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    }
  });

  it('locks scroll when resized down from > 768px to <= 768px while open', () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1024 });
    document.documentElement.style.overflow = '';
    document.body.style.overflow = '';

    const { container, unmount } = mountHarness(<DrawerHarness />);
    try {
      const trigger = container.querySelector<HTMLButtonElement>('.test-filters-toggle-btn');
      expect(trigger?.getAttribute('aria-label')).toBe('Filters');
      expect(trigger?.querySelector('.test-filters-badge')).toBeNull();

      act(() => {
        trigger?.click();
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('true');
      expect(document.documentElement.style.overflow).toBe('');

      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(document.documentElement.style.overflow).toBe('hidden');
      expect(document.body.style.overflow).toBe('hidden');
    } finally {
      unmount();
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: originalWidth,
      });
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    }
  });

  it('dismisses on outside mousedown, backdrop click, Done button, and Escape while restoring trigger focus', () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });

    const { container, unmount } = mountHarness(<DrawerHarness attachDialogRef={false} />);
    try {
      const trigger = container.querySelector<HTMLButtonElement>('.test-filters-toggle-btn');
      const insideBtn = container.querySelector<HTMLButtonElement>('[data-testid="inside-btn"]');
      const outsideBtn = container.querySelector<HTMLButtonElement>('[data-testid="outside-btn"]');
      const doneBtn = container.querySelector<HTMLButtonElement>('.test-filters-sheet-close');

      // Open drawer; mousedown inside shell keeps it open
      act(() => {
        trigger?.click();
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('true');

      act(() => {
        insideBtn?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('true');

      // Mousedown on backdrop prevents default without prematurely closing via outside-mousedown listener
      const backdrop = container.querySelector<HTMLDivElement>('[data-test-filters-backdrop="true"]');
      expect(backdrop).not.toBeNull();
      const backdropMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      act(() => {
        backdrop?.dispatchEvent(backdropMouseDown);
      });
      expect(backdropMouseDown.defaultPrevented).toBe(true);
      expect(trigger?.getAttribute('aria-expanded')).toBe('true');

      // Clicking backdrop closes drawer
      act(() => {
        backdrop?.click();
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');

      // Reopen and close via outside mousedown
      act(() => {
        trigger?.click();
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('true');
      act(() => {
        outsideBtn?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');

      // Reopen and close via Done button (restores focus to trigger)
      act(() => {
        trigger?.click();
      });
      act(() => {
        doneBtn?.click();
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);

      // Reopen and close via Escape key (restores focus to trigger)
      act(() => {
        trigger?.click();
      });
      act(() => {
        insideBtn?.focus();
      });
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);
    } finally {
      unmount();
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: originalWidth,
      });
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    }
  });
});
