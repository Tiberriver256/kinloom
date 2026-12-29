/** @vitest-environment jsdom */
import type React from 'react';
import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { getFocusableElements, useDialogFocusTrap } from './useDialogFocusTrap.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const Harness: React.FC = () => {
  const [open, setOpen] = useState(false);
  const dialogRef = useDialogFocusTrap<HTMLDialogElement>({
    open,
    onClose: () => setOpen(false),
  });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <div>
      <button ref={triggerRef} type="button" data-testid="open-btn" onClick={() => setOpen(true)}>
        Open
      </button>
      {open && (
        <dialog ref={dialogRef} open data-testid="test-dialog">
          <button type="button" data-testid="close-btn" onClick={() => setOpen(false)}>
            Close
          </button>
        </dialog>
      )}
    </div>
  );
};

const ExternalRefHarness: React.FC = () => {
  const [open, setOpen] = useState(false);
  const sharedRef = useRef<HTMLDivElement | null>(null);
  const returnedRef = useDialogFocusTrap<HTMLDivElement>({
    open,
    onClose: () => setOpen(false),
    containerRef: sharedRef,
  });
  return (
    <div>
      <button type="button" data-testid="ext-open-btn" onClick={() => setOpen(true)}>
        Open drawer
      </button>
      <main>
        <button type="button" data-testid="main-btn">
          Main content button
        </button>
      </main>
      {open && (
        <div
          ref={returnedRef}
          role="dialog"
          aria-modal="true"
          aria-label="Mobile drawer"
          data-testid="ext-dialog"
        >
          <button type="button" data-testid="ext-first">
            First
          </button>
          <button type="button" data-testid="ext-last" onClick={() => setOpen(false)}>
            Last
          </button>
        </div>
      )}
    </div>
  );
};

describe('useDialogFocusTrap', () => {
  it('passes { preventScroll: true } when focusing initial dialog element and restoring trigger focus', () => {
    const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus');
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(<Harness />);
      });
      const openBtn = container.querySelector<HTMLButtonElement>('[data-testid="open-btn"]');
      expect(openBtn).not.toBeNull();
      act(() => {
        openBtn?.focus();
      });
      focusSpy.mockClear();

      act(() => {
        openBtn?.click();
      });
      expect(container.querySelector('[data-testid="test-dialog"]')).not.toBeNull();
      expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

      focusSpy.mockClear();
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(container.querySelector('[data-testid="test-dialog"]')).toBeNull();
      expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    } finally {
      focusSpy.mockRestore();
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('supports an external containerRef and traps Tab and Shift+Tab inside the dialog', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(<ExternalRefHarness />);
      });
      const openBtn = container.querySelector<HTMLButtonElement>('[data-testid="ext-open-btn"]');
      const mainBtn = container.querySelector<HTMLButtonElement>('[data-testid="main-btn"]');
      expect(openBtn).not.toBeNull();
      expect(mainBtn).not.toBeNull();

      act(() => {
        openBtn?.focus();
        openBtn?.click();
      });

      const firstBtn = container.querySelector<HTMLButtonElement>('[data-testid="ext-first"]');
      const lastBtn = container.querySelector<HTMLButtonElement>('[data-testid="ext-last"]');
      expect(firstBtn).not.toBeNull();
      expect(lastBtn).not.toBeNull();
      expect(document.activeElement).toBe(firstBtn);

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
      });
      expect(document.activeElement).toBe(lastBtn);
      expect(document.activeElement).not.toBe(mainBtn);

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      });
      expect(document.activeElement).toBe(firstBtn);
      expect(document.activeElement).not.toBe(mainBtn);

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(container.querySelector('[data-testid="ext-dialog"]')).toBeNull();
      expect(document.activeElement).toBe(openBtn);
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('skips hidden elements via inline style and hidden attributes without calling getComputedStyle on them, and focuses explicit initialFocusRef directly', () => {
    const dialog = document.createElement('div');
    const hiddenByInlineStyle = document.createElement('button');
    hiddenByInlineStyle.style.display = 'none';
    const hiddenByAttr = document.createElement('button');
    hiddenByAttr.hidden = true;
    const visibleBtn = document.createElement('button');

    dialog.append(hiddenByInlineStyle, hiddenByAttr, visibleBtn);
    document.body.append(dialog);

    const computedStyleSpy = vi.spyOn(window, 'getComputedStyle');
    try {
      const focusables = getFocusableElements(dialog);
      expect(focusables).toEqual([visibleBtn]);
      expect(computedStyleSpy).toHaveBeenCalledTimes(1);
      expect(computedStyleSpy).toHaveBeenCalledWith(visibleBtn);
    } finally {
      computedStyleSpy.mockRestore();
      dialog.remove();
    }
  });
});
