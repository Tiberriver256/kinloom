/** @vitest-environment jsdom */
import type React from 'react';
import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import {
  isPointerOutsideDialog,
  supportsNativeClosedBy,
  useNativeModalDialog,
} from './useNativeModalDialog.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type DialogProtoPatch = Omit<HTMLDialogElement, 'showModal' | 'close' | 'closedBy'> & {
  showModal?: (() => void) | undefined;
  close?: (() => void) | undefined;
  closedBy?: string | undefined;
};

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

interface HarnessProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly deferClosedBy?: boolean;
  readonly preventScroll?: boolean;
  readonly useTextareaFocus?: boolean;
  readonly returnFocusRef?: React.RefObject<HTMLElement | null>;
  readonly reopenKey?: unknown;
  readonly keepMountedWhenClosed?: boolean;
}

const DialogHarness: React.FC<HarnessProps> = ({
  isOpen,
  onClose,
  deferClosedBy = false,
  preventScroll = false,
  useTextareaFocus = false,
  returnFocusRef,
  reopenKey,
  keepMountedWhenClosed = false,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useNativeModalDialog({
    dialogRef,
    isOpen,
    onClose,
    deferClosedBy,
    preventScroll,
    initialFocusRef: useTextareaFocus ? undefined : closeBtnRef,
    getInitialFocusTarget: useTextareaFocus
      ? (dialog) => dialog.querySelector<HTMLElement>('textarea') ?? closeBtnRef.current
      : undefined,
    returnFocusRef,
    reopenKey,
  });

  if (!isOpen && !keepMountedWhenClosed) {
    return null;
  }

  return (
    <dialog ref={dialogRef} data-testid="modal-dialog">
      {useTextareaFocus && <textarea data-testid="modal-textarea" />}
      <button ref={closeBtnRef} type="button" data-testid="modal-close-btn" onClick={onClose}>
        Close
      </button>
    </dialog>
  );
};

const ReturnFocusHarness: React.FC<{
  readonly triggerEl: HTMLElement | null;
  readonly onClose: () => void;
  readonly reopenKey?: unknown;
}> = ({ triggerEl, onClose, reopenKey }) => {
  const returnFocusRef = useRef<HTMLElement | null>(triggerEl);
  return <DialogHarness isOpen onClose={onClose} returnFocusRef={returnFocusRef} reopenKey={reopenKey} />;
};

const StatefulDeferredHarness: React.FC = () => {
  const [open, setOpen] = useState(true);
  return (
    <DialogHarness
      isOpen={open}
      onClose={() => setOpen(false)}
      deferClosedBy
      preventScroll
      useTextareaFocus
    />
  );
};

describe('useNativeModalDialog helpers', () => {
  it('detects native HTMLDialogElement.prototype.closedBy support', () => {
    const proto = HTMLDialogElement.prototype as DialogProtoPatch;
    const hadOwnClosedBy = Object.hasOwn(proto, 'closedBy');
    const origDescriptor = Object.getOwnPropertyDescriptor(proto, 'closedBy');

    try {
      Reflect.deleteProperty(proto, 'closedBy');
      expect(supportsNativeClosedBy()).toBe(false);

      Object.defineProperty(proto, 'closedBy', {
        configurable: true,
        writable: true,
        value: 'any',
      });
      expect(supportsNativeClosedBy()).toBe(true);
    } finally {
      if (hadOwnClosedBy && origDescriptor) {
        Object.defineProperty(proto, 'closedBy', origDescriptor);
      } else {
        Reflect.deleteProperty(proto, 'closedBy');
      }
    }
  });

  it('checks whether pointer coordinates fall outside a rendered dialog rect', () => {
    const dialog = document.createElement('dialog');
    dialog.getBoundingClientRect = () => makeRect(100, 100, 200, 150);

    expect(isPointerOutsideDialog(dialog, { clientX: 150, clientY: 150 })).toBe(false);
    expect(isPointerOutsideDialog(dialog, { clientX: 50, clientY: 150 })).toBe(true);
    expect(isPointerOutsideDialog(dialog, { clientX: 350, clientY: 150 })).toBe(true);
    expect(isPointerOutsideDialog(dialog, { clientX: 150, clientY: 50 })).toBe(true);
    expect(isPointerOutsideDialog(dialog, { clientX: 150, clientY: 300 })).toBe(true);

    dialog.getBoundingClientRect = () => makeRect(0, 0, 0, 0);
    expect(isPointerOutsideDialog(dialog, { clientX: 50, clientY: 50 })).toBe(false);
  });
});

describe('useNativeModalDialog hook', () => {
  it('uses native showModal/close, sets closedby synchronously, handles Escape once, and restores returnFocusRef', () => {
    const proto = HTMLDialogElement.prototype as DialogProtoPatch;
    const hadShowModal = Object.hasOwn(proto, 'showModal');
    const origShowModal = proto.showModal;
    const hadClose = Object.hasOwn(proto, 'close');
    const origClose = proto.close;

    const showModalSpy = vi.fn(function mockShowModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const closeSpy = vi.fn(function mockClose(this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });

    proto.showModal = showModalSpy;
    proto.close = closeSpy;

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onClose = vi.fn();

    const triggerBtn = document.createElement('button');
    document.body.append(triggerBtn);
    const triggerFocusSpy = vi.spyOn(triggerBtn, 'focus');

    try {
      act(() => {
        root.render(<ReturnFocusHarness triggerEl={triggerBtn} onClose={onClose} reopenKey="v1" />);
      });

      const dialog = container.querySelector<HTMLDialogElement>('[data-testid="modal-dialog"]');
      expect(dialog).not.toBeNull();
      expect(showModalSpy).toHaveBeenCalledTimes(1);
      expect(dialog?.getAttribute('closedby')).toBe('any');
      expect(document.activeElement).toBe(container.querySelector('[data-testid="modal-close-btn"]'));

      // Re-opening with a new key while dialog is already open does not call showModal again
      act(() => {
        root.render(<ReturnFocusHarness triggerEl={triggerBtn} onClose={onClose} reopenKey="v2" />);
      });
      expect(showModalSpy).toHaveBeenCalledTimes(1);

      act(() => {
        dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });

      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(triggerFocusSpy).toHaveBeenCalledWith();
    } finally {
      act(() => root.unmount());
      container.remove();
      triggerBtn.remove();
      if (hadShowModal) {
        proto.showModal = origShowModal;
      } else {
        Reflect.deleteProperty(proto, 'showModal');
      }
      if (hadClose) {
        proto.close = origClose;
      } else {
        Reflect.deleteProperty(proto, 'close');
      }
    }
  });

  it('falls back to open attribute when showModal is missing or throws, and closes when isOpen becomes false', () => {
    const proto = HTMLDialogElement.prototype as DialogProtoPatch;
    const hadShowModal = Object.hasOwn(proto, 'showModal');
    const origShowModal = proto.showModal;
    const hadClose = Object.hasOwn(proto, 'close');
    const origClose = proto.close;

    proto.showModal = () => {
      throw new Error('showModal blocked');
    };
    Reflect.deleteProperty(proto, 'close');

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onClose = vi.fn();

    try {
      act(() => {
        root.render(<DialogHarness isOpen onClose={onClose} keepMountedWhenClosed />);
      });

      const dialog = container.querySelector<HTMLDialogElement>('[data-testid="modal-dialog"]');
      expect(dialog?.hasAttribute('open')).toBe(true);

      act(() => {
        root.render(<DialogHarness isOpen={false} onClose={onClose} keepMountedWhenClosed />);
      });
      expect(dialog?.hasAttribute('open')).toBe(false);
    } finally {
      act(() => root.unmount());
      container.remove();
      if (hadShowModal) {
        proto.showModal = origShowModal;
      } else {
        Reflect.deleteProperty(proto, 'showModal');
      }
      if (hadClose) {
        proto.close = origClose;
      } else {
        Reflect.deleteProperty(proto, 'close');
      }
    }
  });

  it('defers closedby="any" with requestAnimationFrame, cancels on unmount, and restores invoker focus with preventScroll', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    const invokerBtn = document.createElement('button');
    document.body.append(invokerBtn);
    invokerBtn.focus();
    const invokerFocusSpy = vi.spyOn(invokerBtn, 'focus');

    try {
      act(() => {
        root.render(<StatefulDeferredHarness />);
      });

      const dialog = container.querySelector<HTMLDialogElement>('[data-testid="modal-dialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog?.getAttribute('closedby')).toBeNull();
      expect(document.activeElement).toBe(container.querySelector('[data-testid="modal-textarea"]'));

      act(() => {
        for (const cb of rafCallbacks) {
          cb(16);
        }
      });
      expect(dialog?.getAttribute('closedby')).toBe('any');

      invokerFocusSpy.mockClear();
      act(() => {
        dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });

      expect(cancelRafSpy).toHaveBeenCalledWith(1);
      expect(invokerFocusSpy).toHaveBeenCalledWith({ preventScroll: true });
      expect(container.querySelector('[data-testid="modal-dialog"]')).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
      invokerBtn.remove();
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
    }
  });

  it('guards against focusing document.body on close and calls native close when isOpen transitions to false', () => {
    const proto = HTMLDialogElement.prototype as DialogProtoPatch;
    const hadShowModal = Object.hasOwn(proto, 'showModal');
    const origShowModal = proto.showModal;
    const hadClose = Object.hasOwn(proto, 'close');
    const origClose = proto.close;

    proto.showModal = function mockShowModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    const closeSpy = vi.fn(function mockClose(this: HTMLDialogElement) {
      this.removeAttribute('open');
    });
    proto.close = closeSpy;

    const bodyFocusSpy = vi.spyOn(document.body, 'focus');
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onClose = vi.fn();

    try {
      act(() => {
        document.body.focus();
      });
      bodyFocusSpy.mockClear();

      act(() => {
        root.render(<DialogHarness isOpen onClose={onClose} preventScroll keepMountedWhenClosed />);
      });

      act(() => {
        root.render(<DialogHarness isOpen={false} onClose={onClose} preventScroll keepMountedWhenClosed />);
      });

      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(bodyFocusSpy).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      container.remove();
      bodyFocusSpy.mockRestore();
      if (hadShowModal) {
        proto.showModal = origShowModal;
      } else {
        Reflect.deleteProperty(proto, 'showModal');
      }
      if (hadClose) {
        proto.close = origClose;
      } else {
        Reflect.deleteProperty(proto, 'close');
      }
    }
  });

  it('dismisses on outside pointerdown+pointerup when closedBy is unsupported and skips fallback when supported', () => {
    const proto = HTMLDialogElement.prototype as DialogProtoPatch;
    const hadOwnClosedBy = Object.hasOwn(proto, 'closedBy');
    const origDescriptor = Object.getOwnPropertyDescriptor(proto, 'closedBy');

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      Reflect.deleteProperty(proto, 'closedBy');
      const onCloseUnsupported = vi.fn();

      act(() => {
        root.render(<DialogHarness isOpen onClose={onCloseUnsupported} />);
      });

      const dialog = container.querySelector<HTMLDialogElement>('[data-testid="modal-dialog"]');
      expect(dialog).not.toBeNull();
      if (dialog) {
        dialog.getBoundingClientRect = () => makeRect(100, 100, 200, 150);
      }

      // Down inside -> up outside must not dismiss
      act(() => {
        dialog?.dispatchEvent(new PointerEvent('pointerdown', { clientX: 150, clientY: 150, bubbles: true }));
        dialog?.dispatchEvent(new PointerEvent('pointerup', { clientX: 20, clientY: 20, bubbles: true }));
      });
      expect(onCloseUnsupported).not.toHaveBeenCalled();

      // Down outside -> up outside dismisses
      act(() => {
        dialog?.dispatchEvent(new PointerEvent('pointerdown', { clientX: 20, clientY: 20, bubbles: true }));
        dialog?.dispatchEvent(new PointerEvent('pointerup', { clientX: 20, clientY: 20, bubbles: true }));
      });
      expect(onCloseUnsupported).toHaveBeenCalledTimes(1);

      // When native closedBy is supported, pointer fallback is not attached
      Object.defineProperty(proto, 'closedBy', {
        configurable: true,
        writable: true,
        value: 'any',
      });
      const onCloseSupported = vi.fn();
      act(() => {
        root.render(<DialogHarness isOpen onClose={onCloseSupported} reopenKey="native-closedby" />);
      });
      const dialog2 = container.querySelector<HTMLDialogElement>('[data-testid="modal-dialog"]');
      if (dialog2) {
        dialog2.getBoundingClientRect = () => makeRect(100, 100, 200, 150);
      }
      act(() => {
        dialog2?.dispatchEvent(new PointerEvent('pointerdown', { clientX: 20, clientY: 20, bubbles: true }));
        dialog2?.dispatchEvent(new PointerEvent('pointerup', { clientX: 20, clientY: 20, bubbles: true }));
      });
      expect(onCloseSupported).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      container.remove();
      if (hadOwnClosedBy && origDescriptor) {
        Object.defineProperty(proto, 'closedBy', origDescriptor);
      } else {
        Reflect.deleteProperty(proto, 'closedBy');
      }
    }
  });

  it('ignores clicks on child elements outside rect, resets on pointercancel, respects defaultPrevented Escape, handles cancel once, and tolerates throwing close()', () => {
    const proto = HTMLDialogElement.prototype as DialogProtoPatch;
    const hadOwnClosedBy = Object.hasOwn(proto, 'closedBy');
    const origDescriptor = Object.getOwnPropertyDescriptor(proto, 'closedBy');
    const hadShowModal = Object.hasOwn(proto, 'showModal');
    const origShowModal = proto.showModal;
    const hadClose = Object.hasOwn(proto, 'close');
    const origClose = proto.close;

    Reflect.deleteProperty(proto, 'closedBy');
    proto.showModal = function mockShowModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    const throwingCloseSpy = vi.fn(() => {
      throw new DOMException('Not open', 'InvalidStateError');
    });
    proto.close = throwingCloseSpy;

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onClose = vi.fn();

    try {
      act(() => {
        root.render(<DialogHarness isOpen onClose={onClose} keepMountedWhenClosed />);
      });

      const dialog = container.querySelector<HTMLDialogElement>('[data-testid="modal-dialog"]');
      const closeBtn = container.querySelector<HTMLButtonElement>('[data-testid="modal-close-btn"]');
      expect(dialog).not.toBeNull();
      expect(closeBtn).not.toBeNull();
      if (dialog) {
        dialog.getBoundingClientRect = () => makeRect(100, 100, 200, 150);
      }

      // Overflowing child element clicked outside dialog rect must not dismiss
      act(() => {
        closeBtn?.dispatchEvent(new PointerEvent('pointerdown', { clientX: 20, clientY: 20, bubbles: true }));
        closeBtn?.dispatchEvent(new PointerEvent('pointerup', { clientX: 20, clientY: 20, bubbles: true }));
      });
      expect(onClose).not.toHaveBeenCalled();

      // pointercancel clears pressedOutside so subsequent pointerup outside does not dismiss
      act(() => {
        dialog?.dispatchEvent(new PointerEvent('pointerdown', { clientX: 20, clientY: 20, bubbles: true }));
        dialog?.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }));
        dialog?.dispatchEvent(new PointerEvent('pointerup', { clientX: 20, clientY: 20, bubbles: true }));
      });
      expect(onClose).not.toHaveBeenCalled();

      // Already-prevented Escape keydown must not dismiss parent dialog
      act(() => {
        const preventedEscape = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        preventedEscape.preventDefault();
        dialog?.dispatchEvent(preventedEscape);
      });
      expect(onClose).not.toHaveBeenCalled();

      // Native cancel event prevents default, survives throwing close(), removes open, and fires onClose once
      let cancelEvent: Event | undefined;
      act(() => {
        cancelEvent = new Event('cancel', { cancelable: true });
        dialog?.dispatchEvent(cancelEvent);
      });
      expect(cancelEvent?.defaultPrevented).toBe(true);
      expect(throwingCloseSpy).toHaveBeenCalledTimes(1);
      expect(dialog?.hasAttribute('open')).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);

      // Subsequent close event does not fire onClose a second time
      act(() => {
        dialog?.dispatchEvent(new Event('close'));
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      container.remove();
      if (hadOwnClosedBy && origDescriptor) {
        Object.defineProperty(proto, 'closedBy', origDescriptor);
      } else {
        Reflect.deleteProperty(proto, 'closedBy');
      }
      if (hadShowModal) {
        proto.showModal = origShowModal;
      } else {
        Reflect.deleteProperty(proto, 'showModal');
      }
      if (hadClose) {
        proto.close = origClose;
      } else {
        Reflect.deleteProperty(proto, 'close');
      }
    }
  });
});
