import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type PopoverFocusBridge, usePopoverFocusBridge } from './usePopoverFocusBridge.js';

interface HarnessProps {
  readonly isOpen: boolean;
  readonly includePopoverButtons: boolean;
  readonly includeTrailingButton: boolean;
  readonly useNonFocusableAnchor: boolean;
  readonly onDismiss: () => void;
  readonly bridgeBox: { current: PopoverFocusBridge | null };
  readonly popoverRefBox: { current: { current: HTMLDivElement | null } };
}

function PopoverFocusHarness({
  isOpen,
  includePopoverButtons,
  includeTrailingButton,
  useNonFocusableAnchor,
  onDismiss,
  bridgeBox,
  popoverRefBox,
}: HarnessProps) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const spanAnchorRef = useRef<HTMLSpanElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  popoverRefBox.current = popoverRef;
  bridgeBox.current = usePopoverFocusBridge({
    isOpen,
    anchorEl: useNonFocusableAnchor ? spanAnchorRef.current : undefined,
    anchorRef,
    popoverRef,
    onDismiss,
  });

  return (
    <div>
      <span ref={spanAnchorRef}>Anchor Span</span>
      <button ref={anchorRef} type="button" data-testid="anchor">
        Anchor
      </button>
      {includeTrailingButton && (
        <button type="button" data-testid="after">
          After
        </button>
      )}
      <div ref={popoverRef} tabIndex={-1} data-testid="popover">
        {includePopoverButtons && (
          <>
            <button type="button" data-testid="pop-first">
              First
            </button>
            <button type="button" data-testid="pop-last">
              Last
            </button>
          </>
        )}
      </div>
    </div>
  );
}

describe('usePopoverFocusBridge keyboard and focus-restoration branches', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('handles Escape repeat, modifier Tab, Shift+Tab from first item, Tab past last item, and anchorRef fallback', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const onDismiss = vi.fn();
    const bridgeBox: { current: PopoverFocusBridge | null } = { current: null };
    const popoverRefBox: { current: { current: HTMLDivElement | null } } = { current: { current: null } };

    act(() => {
      root.render(
        <PopoverFocusHarness
          isOpen={true}
          includePopoverButtons={true}
          includeTrailingButton={true}
          useNonFocusableAnchor={false}
          onDismiss={onDismiss}
          bridgeBox={bridgeBox}
          popoverRefBox={popoverRefBox}
        />
      );
    });

    const anchor = container.querySelector<HTMLButtonElement>('[data-testid="anchor"]');
    const after = container.querySelector<HTMLButtonElement>('[data-testid="after"]');
    const popFirst = container.querySelector<HTMLButtonElement>('[data-testid="pop-first"]');
    const popLast = container.querySelector<HTMLButtonElement>('[data-testid="pop-last"]');
    expect(anchor && after && popFirst && popLast).toBeTruthy();

    expect(bridgeBox.current?.focusFirstInPopover()).toBe(true);
    expect(document.activeElement).toBe(popFirst);
    expect(bridgeBox.current?.isRestoringFocus()).toBe(false);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', repeat: true, bubbles: true }));
    expect(onDismiss).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, bubbles: true }));

    anchor?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(popFirst);

    popFirst?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(anchor);

    popLast?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(after);

    popFirst?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onDismiss).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(anchor);

    act(() => {
      root.render(
        <PopoverFocusHarness
          isOpen={true}
          includePopoverButtons={true}
          includeTrailingButton={false}
          useNonFocusableAnchor={false}
          onDismiss={onDismiss}
          bridgeBox={bridgeBox}
          popoverRefBox={popoverRefBox}
        />
      );
    });
    const popLast2 = container.querySelector<HTMLButtonElement>('[data-testid="pop-last"]');
    popLast2?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(onDismiss).toHaveBeenCalledTimes(3);

    act(() => {
      root.render(
        <PopoverFocusHarness
          isOpen={true}
          includePopoverButtons={true}
          includeTrailingButton={true}
          useNonFocusableAnchor={true}
          onDismiss={onDismiss}
          bridgeBox={bridgeBox}
          popoverRefBox={popoverRefBox}
        />
      );
    });
    const popLast3 = container.querySelector<HTMLButtonElement>('[data-testid="pop-last"]');
    popLast3?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(onDismiss).toHaveBeenCalledTimes(4);

    act(() => {
      root.render(
        <PopoverFocusHarness
          isOpen={true}
          includePopoverButtons={false}
          includeTrailingButton={false}
          useNonFocusableAnchor={false}
          onDismiss={onDismiss}
          bridgeBox={bridgeBox}
          popoverRefBox={popoverRefBox}
        />
      );
    });
    expect(bridgeBox.current?.focusFirstInPopover()).toBe(false);
    popoverRefBox.current.current?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));

    act(() => {
      root.render(
        <PopoverFocusHarness
          isOpen={false}
          includePopoverButtons={false}
          includeTrailingButton={false}
          useNonFocusableAnchor={false}
          onDismiss={onDismiss}
          bridgeBox={bridgeBox}
          popoverRefBox={popoverRefBox}
        />
      );
    });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));

    act(() => {
      root.unmount();
    });
    expect(bridgeBox.current?.focusFirstInPopover()).toBe(false);
  });
});
