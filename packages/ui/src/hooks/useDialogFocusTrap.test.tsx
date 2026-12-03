/** @vitest-environment jsdom */
import type React from 'react';
import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { useDialogFocusTrap } from './useDialogFocusTrap.js';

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
});
