/** @vitest-environment jsdom */
import type React from 'react';
import { act, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePopoverFocusBridge } from './usePopoverFocusBridge.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

interface HarnessProps {
  readonly emptyPopover?: boolean;
  readonly includeAfterControl?: boolean;
  readonly nonTabbableAnchor?: boolean;
}

const BridgeHarness: React.FC<HarnessProps> = ({
  emptyPopover = false,
  includeAfterControl = true,
  nonTabbableAnchor = false,
}) => {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDialogElement | null>(null);

  const { closePopover, focusFirstInPopover, isRestoringFocus } = usePopoverFocusBridge({
    isOpen: open,
    anchorRef,
    popoverRef,
    onDismiss: () => setOpen(false),
  });

  return (
    <div>
      <button type="button" data-testid="before-btn">
        Before
      </button>
      <button
        ref={anchorRef}
        type="button"
        tabIndex={nonTabbableAnchor ? -1 : 0}
        data-testid="anchor-btn"
        onFocus={() => {
          if (isRestoringFocus()) {
            return;
          }
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
      >
        Anchor
      </button>
      <button type="button" data-testid="focus-first-btn" onClick={() => focusFirstInPopover()}>
        Focus First
      </button>
      {includeAfterControl && (
        <a href="#after" data-testid="after-link">
          After
        </a>
      )}
      {open &&
        createPortal(
          <dialog ref={popoverRef} open data-testid="portaled-popover">
            {emptyPopover ? (
              <span>Read-only preview</span>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="popover-close"
                  onClick={() => closePopover({ restoreFocus: true })}
                >
                  Close
                </button>
                <button
                  type="button"
                  data-testid="popover-action"
                  onClick={() => closePopover({ restoreFocus: false })}
                >
                  Action
                </button>
              </>
            )}
          </dialog>,
          document.body
        )}
    </div>
  );
};

const LastControlHarness: React.FC = () => {
  const [open, setOpen] = useState(true);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDialogElement | null>(null);
  usePopoverFocusBridge({
    isOpen: open,
    anchorRef,
    popoverRef,
    onDismiss: () => setOpen(false),
  });
  return (
    <div>
      <button ref={anchorRef} type="button" data-testid="only-anchor">
        Only Anchor
      </button>
      {open &&
        createPortal(
          <dialog ref={popoverRef} open data-testid="last-popover">
            <button type="button" data-testid="only-popover-btn">
              Only Control
            </button>
          </dialog>,
          document.body
        )}
    </div>
  );
};

function renderHarness(props: HarnessProps = {}): {
  container: HTMLDivElement;
  unmount: () => void;
} {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(<BridgeHarness {...props} />);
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

afterEach(() => {
  document.body.innerHTML = '';
});

describe('usePopoverFocusBridge', () => {
  it('bridges forward Tab from anchor into portaled popover, Shift+Tab back to anchor, and Tab past last control to next document control', () => {
    const { container, unmount } = renderHarness();
    const anchor = container.querySelector<HTMLButtonElement>('[data-testid="anchor-btn"]')!;
    const focusFirstTrigger = container.querySelector<HTMLButtonElement>('[data-testid="focus-first-btn"]')!;

    act(() => {
      anchor.focus();
    });
    expect(document.body.querySelector('[data-testid="portaled-popover"]')).not.toBeNull();
    expect(document.activeElement).toBe(anchor);

    // Forward Tab from anchor moves focus into first focusable control inside portaled dialog
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    const closeBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="popover-close"]')!;
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab from first control returns focus to anchor without closing
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement).toBe(anchor);
    expect(document.body.querySelector('[data-testid="portaled-popover"]')).not.toBeNull();

    // Tab back in, move to last control, then Tab past last control closes popover and focuses next control after anchor
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    const actionBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="popover-action"]')!;
    act(() => {
      actionBtn.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[data-testid="portaled-popover"]')).toBeNull();
    expect(document.activeElement).toBe(focusFirstTrigger);

    unmount();
  });

  it('restores focus to anchor on close button and Escape inside popover without re-opening, and leaves focus alone on Escape from outside or restoreFocus: false', () => {
    const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus');
    const { container, unmount } = renderHarness();
    const beforeBtn = container.querySelector<HTMLButtonElement>('[data-testid="before-btn"]')!;
    const anchor = container.querySelector<HTMLButtonElement>('[data-testid="anchor-btn"]')!;

    // Open via focus, Tab inside, activate close button -> closes and restores focus without re-opening
    act(() => {
      anchor.focus();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    const closeBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="popover-close"]')!;
    expect(document.activeElement).toBe(closeBtn);

    focusSpy.mockClear();
    act(() => {
      closeBtn.click();
    });
    expect(document.body.querySelector('[data-testid="portaled-popover"]')).toBeNull();
    expect(document.activeElement).toBe(anchor);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

    // Re-open via click, Tab inside, press Escape -> closes and restores focus to anchor without re-opening
    act(() => {
      anchor.click();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(
      document.body.querySelector<HTMLButtonElement>('[data-testid="popover-close"]')
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[data-testid="portaled-popover"]')).toBeNull();
    expect(document.activeElement).toBe(anchor);

    // Open via click while focus is elsewhere (beforeBtn), press Escape -> closes without stealing focus to anchor
    act(() => {
      anchor.click();
      beforeBtn.focus();
    });
    expect(document.activeElement).toBe(beforeBtn);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[data-testid="portaled-popover"]')).toBeNull();
    expect(document.activeElement).toBe(beforeBtn);

    // Close with restoreFocus: false does not return focus to anchor
    act(() => {
      anchor.click();
    });
    const actionBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="popover-action"]')!;
    act(() => {
      actionBtn.focus();
      actionBtn.click();
    });
    expect(document.body.querySelector('[data-testid="portaled-popover"]')).toBeNull();
    expect(document.activeElement).not.toBe(anchor);

    focusSpy.mockRestore();
    unmount();
  });

  it('handles empty popovers, non-tabbable anchors via compareDocumentPosition, and last-in-document anchors without trapping', () => {
    // 1. Empty popover: Tab does not trap and focusFirstInPopover returns false
    const emptyRender = renderHarness({ emptyPopover: true });
    const emptyAnchor = emptyRender.container.querySelector<HTMLButtonElement>('[data-testid="anchor-btn"]')!;
    act(() => {
      emptyAnchor.focus();
    });
    const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(tabEvent);
    });
    expect(tabEvent.defaultPrevented).toBe(false);
    emptyRender.unmount();

    // 2. Non-tabbable anchor falls back to compareDocumentPosition to find next focusable control
    const nonTabbableRender = renderHarness({ nonTabbableAnchor: true });
    const nonTabAnchor = nonTabbableRender.container.querySelector<HTMLButtonElement>(
      '[data-testid="anchor-btn"]'
    )!;
    const nextBtn = nonTabbableRender.container.querySelector<HTMLButtonElement>(
      '[data-testid="focus-first-btn"]'
    )!;
    act(() => {
      nonTabAnchor.click();
    });
    const actionBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="popover-action"]')!;
    act(() => {
      actionBtn.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[data-testid="portaled-popover"]')).toBeNull();
    expect(document.activeElement).toBe(nextBtn);
    nonTabbableRender.unmount();

    // 3. When anchor has no following focusable control, Tab past last control closes popover without preventing default
    const lastContainer = document.createElement('div');
    document.body.append(lastContainer);
    const root = createRoot(lastContainer);
    act(() => {
      root.render(<LastControlHarness />);
    });
    const onlyPopoverBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="only-popover-btn"]'
    )!;
    const exitTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => {
      onlyPopoverBtn.focus();
      window.dispatchEvent(exitTab);
    });
    expect(exitTab.defaultPrevented).toBe(false);
    expect(document.body.querySelector('[data-testid="last-popover"]')).toBeNull();

    act(() => {
      root.unmount();
    });
    lastContainer.remove();
  });
});
