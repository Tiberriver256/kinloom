/** @vitest-environment jsdom */
import type React from 'react';
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  measureStickySubbarHeight,
  syncStickySubbarHeightVar,
  useStickySubbarOffset,
} from './useStickySubbarOffset.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

interface MockResizeObserverRecord {
  readonly callback: ResizeObserverCallback;
  readonly observed: Element[];
  disconnected: boolean;
}

const cleanups: Array<() => void> = [];

function mountComponent(element: React.ReactElement): {
  container: HTMLDivElement;
  rerender: (next: React.ReactElement) => void;
  unmount: () => void;
} {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  let unmounted = false;
  const unmount = (): void => {
    if (unmounted) {
      return;
    }
    unmounted = true;
    act(() => {
      root.unmount();
    });
    container.remove();
  };
  cleanups.push(unmount);
  return {
    container,
    rerender: (next: React.ReactElement) => {
      act(() => {
        root.render(next);
      });
    },
    unmount,
  };
}

interface TestStickySubbarProps {
  readonly position?: string;
  readonly display?: string;
  readonly height?: number;
  readonly getHeight?: () => number;
  readonly active?: boolean;
  readonly testId?: string;
}

const TestStickySubbar: React.FC<TestStickySubbarProps> = ({
  position = 'sticky',
  display = 'flex',
  height = 48,
  getHeight,
  active = true,
  testId = 'sticky-subbar',
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useStickySubbarOffset(ref, active);

  return (
    <div
      ref={(node) => {
        ref.current = node;
        if (node) {
          node.style.position = position;
          node.style.display = display;
          node.getBoundingClientRect = () => {
            const measuredHeight = getHeight ? getHeight() : height;
            return {
              x: 0,
              y: 58,
              top: 58,
              left: 0,
              right: 1280,
              bottom: 58 + measuredHeight,
              width: 1280,
              height: measuredHeight,
              toJSON: () => ({}),
            } as DOMRect;
          };
        }
      }}
      data-testid={testId}
    />
  );
};

describe('useStickySubbarOffset', () => {
  let originalResizeObserver: typeof globalThis.ResizeObserver | undefined;
  let observerRecords: MockResizeObserverRecord[];

  beforeEach(() => {
    originalResizeObserver = globalThis.ResizeObserver;
    observerRecords = [];
    document.documentElement.style.removeProperty('--sticky-subbar-height');
  });

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    if (originalResizeObserver === undefined) {
      Reflect.deleteProperty(globalThis, 'ResizeObserver');
    } else {
      globalThis.ResizeObserver = originalResizeObserver;
    }
    document.documentElement.style.removeProperty('--sticky-subbar-height');
    vi.restoreAllMocks();
  });

  function installMockResizeObserver(options?: { readonly emitInitial?: boolean }): void {
    const emitInitial = options?.emitInitial ?? true;

    class MockResizeObserver implements ResizeObserver {
      private readonly record: MockResizeObserverRecord;

      constructor(callback: ResizeObserverCallback) {
        this.record = {
          callback,
          observed: [],
          disconnected: false,
        };
        observerRecords.push(this.record);
      }

      observe(target: Element): void {
        this.record.observed.push(target);
        if (emitInitial) {
          const rect = target.getBoundingClientRect();
          this.record.callback(
            [
              {
                target,
                borderBoxSize: [{ blockSize: rect.height, inlineSize: rect.width }],
                contentRect: { height: rect.height, width: rect.width } as DOMRectReadOnly,
              } as unknown as ResizeObserverEntry,
            ],
            this
          );
        }
      }

      unobserve(): void {}

      disconnect(): void {
        this.record.disconnected = true;
      }
    }

    globalThis.ResizeObserver = MockResizeObserver;
  }

  it('defers initial measurement to ResizeObserver without forcing synchronous layout on mount', () => {
    installMockResizeObserver({ emitInitial: false });
    const getComputedStyleSpy = vi.spyOn(window, 'getComputedStyle');
    const getHeightSpy = vi.fn(() => 48);

    const { container, unmount } = mountComponent(
      <TestStickySubbar position="sticky" getHeight={getHeightSpy} />
    );

    expect(getComputedStyleSpy).not.toHaveBeenCalled();
    expect(getHeightSpy).not.toHaveBeenCalled();
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('');

    const barEl = container.querySelector('[data-testid="sticky-subbar"]') as HTMLDivElement;
    act(() => {
      observerRecords[0]?.callback(
        [
          {
            target: barEl,
            borderBoxSize: [{ blockSize: 54, inlineSize: 390 }],
            contentRect: { height: 54 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      );
    });
    expect(getHeightSpy).not.toHaveBeenCalled();
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('54px');

    unmount();
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('');
  });

  it('publishes --sticky-subbar-height, updates on ResizeObserver multi-row wrapping, and cleans up on unmount', () => {
    installMockResizeObserver();

    const { container, unmount } = mountComponent(<TestStickySubbar position="sticky" height={48.4} />);

    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('49px');
    expect(observerRecords).toHaveLength(1);
    const barEl = container.querySelector('[data-testid="sticky-subbar"]') as HTMLDivElement;
    expect(observerRecords[0]?.observed).toContain(barEl);

    // Simulate admin nav bar wrapping onto two rows at narrow viewport / 200% zoom
    act(() => {
      observerRecords[0]?.callback(
        [
          {
            target: barEl,
            borderBoxSize: [{ blockSize: 96.2, inlineSize: 375 }],
            contentRect: { height: 80 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      );
    });
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('97px');

    // Simulate bar unwrapping back to a single row
    act(() => {
      observerRecords[0]?.callback(
        [
          {
            target: barEl,
            borderBoxSize: [{ blockSize: 52, inlineSize: 1280 }],
            contentRect: { height: 44 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      );
    });
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('52px');

    unmount();
    expect(observerRecords[0]?.disconnected).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('');
  });

  it('falls back to getBoundingClientRect and window resize listener when ResizeObserver is unavailable', () => {
    Reflect.deleteProperty(globalThis, 'ResizeObserver');

    let currentHeight = 50;
    const { unmount } = mountComponent(
      <TestStickySubbar position="sticky" getHeight={() => currentHeight} />
    );
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('50px');

    currentHeight = 88;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('88px');

    unmount();
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('');
  });

  it('ignores non-sticky and hidden elements so desktop timeline-spine contributes 0px', () => {
    installMockResizeObserver();

    const { container, unmount } = mountComponent(<TestStickySubbar position="relative" height={240} />);
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('');

    // Transition to mobile breakpoint where element becomes position: sticky
    const barEl = container.querySelector('[data-testid="sticky-subbar"]') as HTMLDivElement;
    barEl.style.position = 'sticky';
    barEl.getBoundingClientRect = () =>
      ({
        height: 49,
        width: 375,
        top: 58,
        left: 0,
        right: 375,
        bottom: 107,
        x: 0,
        y: 58,
        toJSON: () => ({}),
      }) as DOMRect;

    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('49px');

    // Transition to display: none
    barEl.style.display = 'none';
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('');

    unmount();
  });

  it('tracks multiple mounted sticky subbars using the largest active height and handles active=false', () => {
    installMockResizeObserver();

    const first = mountComponent(<TestStickySubbar position="sticky" height={44} testId="bar-a" />);
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('44px');

    const second = mountComponent(<TestStickySubbar position="sticky" height={72} testId="bar-b" />);
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('72px');

    // Disabling the taller bar falls back to the shorter mounted bar
    second.rerender(<TestStickySubbar position="sticky" height={72} active={false} testId="bar-b" />);
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('44px');

    first.unmount();
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('');
  });

  it('handles contentRect fallback and null elements safely', () => {
    expect(measureStickySubbarHeight(null)).toBe(0);
    const div = document.createElement('div');
    document.body.append(div);
    div.style.position = 'sticky';
    div.style.display = 'block';
    div.getBoundingClientRect = () => ({ height: 0 }) as DOMRect;
    expect(measureStickySubbarHeight(div, undefined, 54.1)).toBe(55);
    expect(measureStickySubbarHeight(div, undefined, 0)).toBe(0);
    div.remove();
    syncStickySubbarHeightVar();
    expect(document.documentElement.style.getPropertyValue('--sticky-subbar-height')).toBe('');
  });
});
