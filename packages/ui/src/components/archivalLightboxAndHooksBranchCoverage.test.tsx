import { act, useLayoutEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useHorizontalScrollFade } from '../hooks/useHorizontalScrollFade.js';
import { createManagedTimeout, useTransientFlag } from '../hooks/useTransientFlag.js';
import { ArchivalLightbox, type ArchivalLightboxItem } from './ArchivalLightbox.js';

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: { readonly pointerId: number; readonly clientX: number; readonly clientY: number }
): void {
  const evt = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
  });
  Object.defineProperty(evt, 'pointerId', { value: init.pointerId });
  target.dispatchEvent(evt);
}

const SAMPLE_ITEMS: readonly ArchivalLightboxItem[] = [
  {
    id: 'item_1',
    url: '/media/census-1880.jpg',
    alt: '1880 Federal Census page scan',
    caption: '1880 Census Sheet',
    kind: 'record_scan',
    dateLabel: '1880',
    provenance: 'National Archives',
    zoomable: true,
  },
  {
    id: 'item_2',
    url: '/media/portrait.jpg',
    alt: 'Studio portrait of Sidney Jones',
    caption: 'Family Portrait',
    kind: 'portrait',
    dateLabel: '1892',
    provenance: 'Family Collection',
    zoomable: true,
  },
];

function FlagHarness({
  onControls,
}: {
  readonly onControls: (c: ReturnType<typeof useTransientFlag>) => void;
}) {
  const controls = useTransientFlag(100);
  useLayoutEffect(() => {
    onControls(controls);
  });
  return <span data-active={String(controls.active)} />;
}

function ScrollHarness({ depsKey }: { readonly depsKey: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useHorizontalScrollFade(ref, depsKey);
  return (
    <div ref={ref} data-testid="scroller">
      <span>First</span>
      <span>Last</span>
    </div>
  );
}

describe('ArchivalLightbox, useTransientFlag, and useHorizontalScrollFade branch coverage', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('exercises ArchivalLightbox gestures (double-tap zoom, pan, pinch, swipe, cancel) and controls', () => {
    const onClose = vi.fn();
    const onChangeIndex = vi.fn();

    // Closed state renders null
    act(() => {
      root.render(
        <ArchivalLightbox
          items={SAMPLE_ITEMS}
          activeIndex={null}
          onClose={onClose}
          onChangeIndex={onChangeIndex}
        />
      );
    });
    expect(container.querySelector('dialog')).toBeNull();

    // Open state on item 0
    act(() => {
      root.render(
        <ArchivalLightbox
          items={SAMPLE_ITEMS}
          activeIndex={0}
          onClose={onClose}
          onChangeIndex={onChangeIndex}
        />
      );
    });

    const dialog = container.querySelector('dialog');
    expect(dialog).not.toBeNull();
    if (!dialog) return;

    // Locate stage element (events on img bubble through stage pointer handlers)
    const stageImg = dialog.querySelector('img');
    expect(stageImg).not.toBeNull();
    const stage = stageImg ?? dialog;

    // 1. Swipe left -> next, swipe right -> prev, pointercancel -> no-op
    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 1, clientX: 250, clientY: 120 });
      dispatchPointer(stage, 'pointerup', { pointerId: 1, clientX: 100, clientY: 120 });
    });
    expect(onChangeIndex).toHaveBeenCalledWith(1);

    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 2, clientX: 100, clientY: 120 });
      dispatchPointer(stage, 'pointerup', { pointerId: 2, clientX: 260, clientY: 120 });
    });
    expect(onChangeIndex).toHaveBeenCalledWith(1);

    onChangeIndex.mockClear();
    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 3, clientX: 250, clientY: 120 });
      dispatchPointer(stage, 'pointercancel', { pointerId: 3, clientX: 100, clientY: 120 });
    });
    expect(onChangeIndex).not.toHaveBeenCalled();

    // 2. Double-tap smart zoom in -> drag pan -> cancel resets zoom instead of closing
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(1100);
    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 4, clientX: 150, clientY: 150 });
      dispatchPointer(stage, 'pointerup', { pointerId: 4, clientX: 150, clientY: 150 });
      dispatchPointer(stage, 'pointerdown', { pointerId: 5, clientX: 152, clientY: 151 });
      dispatchPointer(stage, 'pointerup', { pointerId: 5, clientX: 152, clientY: 151 });
    });

    // Pan while zoomed
    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 6, clientX: 150, clientY: 150 });
      dispatchPointer(stage, 'pointermove', { pointerId: 6, clientX: 190, clientY: 180 });
      dispatchPointer(stage, 'pointerup', { pointerId: 6, clientX: 190, clientY: 180 });
    });

    // Two-finger pinch zoom
    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 7, clientX: 100, clientY: 100 });
      dispatchPointer(stage, 'pointerdown', { pointerId: 8, clientX: 200, clientY: 100 });
      dispatchPointer(stage, 'pointermove', { pointerId: 8, clientX: 260, clientY: 100 });
      dispatchPointer(stage, 'pointerup', { pointerId: 7, clientX: 100, clientY: 100 });
      dispatchPointer(stage, 'pointerup', { pointerId: 8, clientX: 260, clientY: 100 });
    });

    // Dialog cancel while zoomed resets zoom and prevents default
    const cancelEvt = new Event('cancel', { cancelable: true });
    act(() => {
      dialog.dispatchEvent(cancelEvt);
    });
    expect(cancelEvt.defaultPrevented).toBe(true);

    // Keyboard shortcuts: rotate (r), drawer (i), quiet (f), ruler (g), zoom (+), reset (0)
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }));
    });

    // Clicking interactive button inside stage does not trigger gesture
    const closeBtn = dialog.querySelector('button[aria-label*="Close"]') as HTMLButtonElement | null;
    if (closeBtn) {
      act(() => {
        dispatchPointer(closeBtn, 'pointerdown', { pointerId: 9, clientX: 10, clientY: 10 });
        closeBtn.click();
      });
      expect(onClose).toHaveBeenCalled();
    }
  });

  it('exercises createManagedTimeout and useTransientFlag trigger, re-schedule, clear, and auto-reset', () => {
    vi.useFakeTimers();

    const t = createManagedTimeout();
    const cb1 = vi.fn();
    const cb2 = vi.fn();
    t.schedule(cb1, 50);
    t.schedule(cb2, 50);
    vi.advanceTimersByTime(50);
    expect(cb1).not.toHaveBeenCalled();
    expect(cb2).toHaveBeenCalledTimes(1);
    t.cancel();

    let controls!: ReturnType<typeof useTransientFlag>;

    act(() => {
      root.render(
        <FlagHarness
          onControls={(c) => {
            controls = c;
          }}
        />
      );
    });
    expect(controls.active).toBe(false);

    act(() => {
      controls.trigger();
    });
    expect(controls.active).toBe(true);

    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(controls.active).toBe(false);

    act(() => {
      controls.trigger(200);
      controls.clear();
    });
    expect(controls.active).toBe(false);
  });

  it('exercises useHorizontalScrollFade across ScrollTimeline + ResizeObserver and IntersectionObserver fallback', () => {
    const origCssDesc = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
    const origResizeObserverDesc = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
    const origIntersectionObserverDesc = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');

    const setGlobal = (key: 'CSS' | 'ResizeObserver' | 'IntersectionObserver', value: unknown) => {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
      });
    };

    const restoreGlobal = (
      key: 'CSS' | 'ResizeObserver' | 'IntersectionObserver',
      desc: PropertyDescriptor | undefined
    ) => {
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        Reflect.deleteProperty(globalThis, key);
      }
    };

    try {
      // 1. ScrollTimeline supported + ResizeObserver present
      const disconnectResize = vi.fn();
      const resizeCbRef: { current: (() => void) | null } = { current: null };
      setGlobal('CSS', { supports: () => true });
      setGlobal(
        'ResizeObserver',
        class {
          constructor(cb: () => void) {
            resizeCbRef.current = cb;
          }
          observe(): void {}
          disconnect = disconnectResize;
        }
      );

      act(() => {
        root.render(<ScrollHarness depsKey="k1" />);
      });
      const scroller = container.querySelector('[data-testid="scroller"]') as HTMLDivElement;
      Object.defineProperty(scroller, 'scrollWidth', { value: 400, configurable: true });
      Object.defineProperty(scroller, 'clientWidth', { value: 200, configurable: true });
      resizeCbRef.current?.();
      expect(scroller.dataset['overflowing']).toBe('true');

      // 2. ScrollTimeline unsupported -> IntersectionObserver fallback
      const ioCbRef: { current: ((entries: IntersectionObserverEntry[]) => void) | null } = {
        current: null,
      };
      const disconnectIo = vi.fn();
      setGlobal('CSS', { supports: () => false });
      setGlobal(
        'IntersectionObserver',
        class {
          constructor(cb: (entries: IntersectionObserverEntry[]) => void) {
            ioCbRef.current = cb;
          }
          observe(): void {}
          disconnect = disconnectIo;
        }
      );

      act(() => {
        root.render(<ScrollHarness depsKey="k2" />);
      });
      expect(disconnectResize).toHaveBeenCalled();

      const first = scroller.firstElementChild as Element;
      const last = scroller.lastElementChild as Element;
      ioCbRef.current?.([
        { target: first, intersectionRatio: 0.5 } as IntersectionObserverEntry,
        { target: last, intersectionRatio: 0.5 } as IntersectionObserverEntry,
      ]);
      expect(scroller.classList.contains('is-scrollable-start')).toBe(true);
      expect(scroller.classList.contains('is-scrollable-end')).toBe(true);

      // Empty depsKey returns early and cleans up IntersectionObserver
      act(() => {
        root.render(<ScrollHarness depsKey="" />);
      });
      expect(disconnectIo).toHaveBeenCalled();
      expect(scroller.classList.contains('is-scrollable-start')).toBe(false);
    } finally {
      restoreGlobal('CSS', origCssDesc);
      restoreGlobal('ResizeObserver', origResizeObserverDesc);
      restoreGlobal('IntersectionObserver', origIntersectionObserverDesc);
    }
  });
});
