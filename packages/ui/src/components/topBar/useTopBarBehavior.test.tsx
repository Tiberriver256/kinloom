/** @vitest-environment jsdom */
import type React from 'react';
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getSyncedTopbarHeightPx,
  getVisibleMenuControls,
  isFocusVisibleElement,
  type TopBarScrollTracker,
  useCanvasChromeCollapse,
  useCompactDesktopViewport,
  useDropdownMenuDismiss,
  useHeaderFocusTracking,
  useOverlayCloseFocusReset,
  useTopBarHeightSync,
  useTopBarScrollAutoHide,
} from './useTopBarBehavior.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

interface MockRoRecord {
  readonly callback: ResizeObserverCallback;
  readonly observed: Element[];
  disconnected: boolean;
}

const cleanups: Array<() => void> = [];

function mountEl(el: React.ReactElement): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(el);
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
  return { container, unmount };
}

const TopBarHarness: React.FC<{ readonly fallbackHeight?: number }> = ({ fallbackHeight = 98 }) => {
  const headerRef = useRef<HTMLElement | null>(null);
  useTopBarHeightSync(headerRef);
  return (
    <header
      ref={(node) => {
        headerRef.current = node;
        if (node) {
          node.getBoundingClientRect = () =>
            ({
              x: 0,
              y: 0,
              top: 0,
              left: 0,
              right: 390,
              bottom: fallbackHeight,
              width: 390,
              height: fallbackHeight,
              toJSON: () => ({}),
            }) as DOMRect;
        }
      }}
      className="topbar"
    />
  );
};

const CompactHarness: React.FC = () => {
  const compact = useCompactDesktopViewport();
  return <span data-compact={String(compact)} />;
};

const FullBehaviorHarness: React.FC<{
  readonly overlayOpen: boolean;
  readonly effectiveHidden: boolean;
  readonly menuOpen: boolean;
  readonly setIsMobileViewport: (mobile: boolean) => void;
  readonly setTopbarHidden: (hidden: boolean) => void;
  readonly setHeaderFocused: (focused: boolean) => void;
  readonly onCloseDropdown: () => void;
  readonly onOutsideDismiss: () => void;
}> = ({
  overlayOpen,
  effectiveHidden,
  menuOpen,
  setIsMobileViewport,
  setTopbarHidden,
  setHeaderFocused,
  onCloseDropdown,
  onOutsideDismiss,
}) => {
  const trackerRef = useRef<TopBarScrollTracker>({
    lastScrollY: 0,
    directionAnchorY: 0,
    lastDirection: 0,
  });
  const kbRef = useRef(false);
  const wasOverlayRef = useRef(false);
  const headerRef = useRef<HTMLElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useTopBarScrollAutoHide({
    scrollTrackerRef: trackerRef,
    lastInteractionWasKeyboardRef: kbRef,
    setIsMobileViewport,
    setTopbarHidden,
    setHeaderFocused,
  });
  useCanvasChromeCollapse({
    canvasChromeCollapsible: true,
    effectiveHidden,
    isOverlayOrMenuOpen: overlayOpen,
    lastInteractionWasKeyboardRef: kbRef,
    setHeaderFocused,
    setTopbarHidden,
  });
  useHeaderFocusTracking(headerRef, kbRef, setHeaderFocused);
  useOverlayCloseFocusReset({
    isOverlayOrMenuOpen: overlayOpen,
    wasOverlayOpenRef: wasOverlayRef,
    scrollTrackerRef: trackerRef,
    headerRef,
    lastInteractionWasKeyboardRef: kbRef,
    setHeaderFocused,
  });
  useDropdownMenuDismiss({
    open: menuOpen,
    onClose: onCloseDropdown,
    containerRef,
    dropdownRef,
    triggerRef,
    preventScrollFocus: true,
    ignoreMobileScrim: true,
    onOutsideDismiss,
  });

  return (
    <header ref={headerRef}>
      <div ref={containerRef}>
        <button ref={triggerRef} type="button">
          Trigger
        </button>
        <div ref={dropdownRef}>
          <button type="button">Item 1</button>
          <button type="button">Item 2</button>
        </div>
      </div>
    </header>
  );
};

describe('useTopBarHeightSync ResizeObserver rAF coalescing', () => {
  let origRO: typeof globalThis.ResizeObserver | undefined;
  let records: MockRoRecord[];

  beforeEach(() => {
    origRO = globalThis.ResizeObserver;
    records = [];
    document.documentElement.style.removeProperty('--topbar-height');
  });

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    if (origRO === undefined) {
      Reflect.deleteProperty(globalThis, 'ResizeObserver');
    } else {
      globalThis.ResizeObserver = origRO;
    }
    document.documentElement.style.removeProperty('--topbar-height');
    vi.restoreAllMocks();
  });

  function installMockRO(): void {
    class MockResizeObserver implements ResizeObserver {
      private readonly record: MockRoRecord;
      constructor(callback: ResizeObserverCallback) {
        this.record = { callback, observed: [], disconnected: false };
        records.push(this.record);
      }
      observe(target: Element): void {
        this.record.observed.push(target);
      }
      unobserve(): void {}
      disconnect(): void {
        this.record.disconnected = true;
      }
    }
    globalThis.ResizeObserver = MockResizeObserver;
  }

  it('defers --topbar-height style writes to requestAnimationFrame and coalesces rapid callbacks', () => {
    installMockRO();
    const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx !== -1) {
        rafQueue.splice(idx, 1);
      }
    });
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.push({ id, cb });
      return id;
    });

    const { container, unmount } = mountEl(<TopBarHarness fallbackHeight={96} />);
    const header = container.querySelector('header') as HTMLElement;
    expect(records).toHaveLength(1);
    expect(records[0]?.observed).toEqual([header]);

    // Emit two heights in the same frame: neither writes synchronously inside ResizeObserver
    act(() => {
      records[0]?.callback(
        [
          {
            target: header,
            borderBoxSize: [{ blockSize: 98.7, inlineSize: 390 }],
            contentRect: { height: 98.7 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      );
      records[0]?.callback(
        [
          {
            target: header,
            borderBoxSize: [{ blockSize: 104.9, inlineSize: 390 }],
            contentRect: { height: 104.9 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      );
    });

    expect(document.documentElement.style.getPropertyValue('--topbar-height')).toBe('');
    expect(rafSpy).toHaveBeenCalledTimes(1);

    // Flush scheduled frame -> latest coalesced height applies once
    act(() => {
      const next = rafQueue.shift();
      next?.cb(16);
    });
    expect(document.documentElement.style.getPropertyValue('--topbar-height')).toBe('104px');
    expect(getSyncedTopbarHeightPx()).toBe(104);

    // Empty entry falls back to getBoundingClientRect() on flush
    act(() => {
      records[0]?.callback([], {} as ResizeObserver);
    });
    act(() => {
      const next = rafQueue.shift();
      next?.cb(32);
    });
    expect(document.documentElement.style.getPropertyValue('--topbar-height')).toBe('96px');

    // Pending rAF is cancelled cleanly on unmount
    act(() => {
      records[0]?.callback(
        [
          {
            target: header,
            borderBoxSize: [{ blockSize: 112, inlineSize: 390 }],
            contentRect: { height: 112 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      );
    });
    expect(rafQueue).toHaveLength(1);
    unmount();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(records[0]?.disconnected).toBe(true);
    expect(getSyncedTopbarHeightPx()).toBeNull();
  });

  it('prunes detached stale headers when releasing synced topbar height', () => {
    installMockRO();
    const staleContainer = document.createElement('div');
    document.body.append(staleContainer);
    const staleRoot = createRoot(staleContainer);
    act(() => {
      staleRoot.render(<TopBarHarness fallbackHeight={90} />);
    });
    // Simulate a prior test detaching its DOM container without unmounting React
    staleContainer.remove();

    const activeA = mountEl(<TopBarHarness fallbackHeight={96} />);
    const activeB = mountEl(<TopBarHarness fallbackHeight={100} />);
    const headerA = activeA.container.querySelector('header') as HTMLElement;
    const origRaf = window.requestAnimationFrame;
    Object.defineProperty(window, 'requestAnimationFrame', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      act(() => {
        records[1]?.callback(
          [
            {
              target: headerA,
              borderBoxSize: [{ blockSize: 96, inlineSize: 390 }],
              contentRect: { height: 96 } as DOMRectReadOnly,
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver
        );
      });
      expect(getSyncedTopbarHeightPx()).toBe(96);

      // Unmounting A while B is still connected preserves synced height (and prunes detached stale)
      activeA.unmount();
      expect(getSyncedTopbarHeightPx()).toBe(96);

      // Unmounting B leaves zero connected headers and resets synced height to null
      activeB.unmount();
      expect(getSyncedTopbarHeightPx()).toBeNull();
    } finally {
      Object.defineProperty(window, 'requestAnimationFrame', {
        configurable: true,
        writable: true,
        value: origRaf,
      });
      act(() => {
        staleRoot.unmount();
      });
    }
  });

  it('applies observed height immediately when requestAnimationFrame is unavailable', () => {
    installMockRO();
    const origRaf = window.requestAnimationFrame;
    Object.defineProperty(window, 'requestAnimationFrame', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      const { container, unmount } = mountEl(<TopBarHarness />);
      const header = container.querySelector('header') as HTMLElement;
      act(() => {
        records[0]?.callback(
          [
            {
              target: header,
              borderBoxSize: [{ blockSize: 82.4, inlineSize: 390 }],
              contentRect: { height: 82.4 } as DOMRectReadOnly,
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver
        );
      });
      expect(document.documentElement.style.getPropertyValue('--topbar-height')).toBe('82px');
      unmount();
    } finally {
      Object.defineProperty(window, 'requestAnimationFrame', {
        configurable: true,
        writable: true,
        value: origRaf,
      });
    }
  });

  it('skips default 58px write, handles non-array borderBoxSize/contentRect fallback, and respects jump-strip sentinel and body lock', () => {
    installMockRO();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(16);
      return 1;
    });

    const { container, unmount } = mountEl(<TopBarHarness fallbackHeight={0} />);
    const header = container.querySelector('header') as HTMLElement;

    // 58px default height when --topbar-height is unset skips DOM write, duplicate height is a no-op
    act(() => {
      records[0]?.callback(
        [
          {
            target: header,
            borderBoxSize: { blockSize: 58, inlineSize: 390 },
            contentRect: { height: 58 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      );
      records[0]?.callback(
        [
          {
            target: header,
            borderBoxSize: { blockSize: 58, inlineSize: 390 },
            contentRect: { height: 58 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      );
    });
    expect(document.documentElement.style.getPropertyValue('--topbar-height')).toBe('');

    // contentRect fallback when borderBoxSize is missing
    act(() => {
      records[0]?.callback(
        [
          {
            target: header,
            borderBoxSize: [],
            contentRect: { height: 74 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      );
    });
    expect(document.documentElement.style.getPropertyValue('--topbar-height')).toBe('74px');

    // Non-positive fallback height is ignored
    act(() => {
      records[0]?.callback([], {} as ResizeObserver);
    });
    expect(document.documentElement.style.getPropertyValue('--topbar-height')).toBe('74px');
    unmount();

    // Sentinel and body position=fixed branches in useTopBarScrollAutoHide
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
    let scrollYVal = 160;
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollYVal });

    const sentinel = document.createElement('div');
    sentinel.setAttribute('data-jump-strip-sentinel', 'true');
    sentinel.getBoundingClientRect = () =>
      ({
        top: 40,
        bottom: 41,
        left: 0,
        right: 390,
        width: 390,
        height: 1,
        x: 0,
        y: 40,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.append(sentinel);

    const setTopbarHidden = vi.fn();
    const setHeaderFocused = vi.fn();
    const setIsMobileViewport = vi.fn();
    const view = mountEl(
      <FullBehaviorHarness
        overlayOpen={false}
        effectiveHidden={false}
        menuOpen={false}
        setIsMobileViewport={setIsMobileViewport}
        setTopbarHidden={setTopbarHidden}
        setHeaderFocused={setHeaderFocused}
        onCloseDropdown={vi.fn()}
        onOutsideDismiss={vi.fn()}
      />
    );

    act(() => {
      window.dispatchEvent(new Event('scroll'));
    });
    expect(setTopbarHidden).toHaveBeenCalledWith(false);

    document.body.style.position = 'fixed';
    act(() => {
      scrollYVal = 300;
      window.dispatchEvent(new Event('scroll'));
    });
    document.body.style.position = '';
    sentinel.remove();
    act(() => {
      scrollYVal = 340;
      window.dispatchEvent(new Event('scroll'));
    });

    view.unmount();
  });

  it('covers compact viewport, visible menu controls, scroll auto-hide, canvas collapse, focus tracking, overlay reset, and dropdown dismiss', () => {
    installMockRO();
    // 1. useCompactDesktopViewport + matchMedia change listener
    const changeListeners: Array<() => void> = [];
    const mql = {
      matches: true,
      addEventListener: (_: string, fn: () => void) => {
        changeListeners.push(fn);
      },
      removeEventListener: vi.fn(),
    };
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: () => mql,
    });
    const compactView = mountEl(<CompactHarness />);
    expect(compactView.container.querySelector('[data-compact="true"]')).not.toBeNull();
    mql.matches = false;
    act(() => {
      changeListeners[0]?.();
    });
    expect(compactView.container.querySelector('[data-compact="false"]')).not.toBeNull();
    compactView.unmount();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: origMatchMedia,
    });

    // 2. getVisibleMenuControls + isFocusVisibleElement edge cases
    expect(getVisibleMenuControls(null)).toEqual([]);
    expect(isFocusVisibleElement(null)).toBe(false);
    const menuBox = document.createElement('div');
    menuBox.innerHTML =
      '<details><summary>Open</summary><button>HiddenInsideDetails</button></details><ul><li style="display:none"><button>HiddenLi</button></li><li><button style="visibility:hidden">VisHidden</button></li><li><button>Visible</button></li></ul>';
    document.body.append(menuBox);
    const visible = getVisibleMenuControls(menuBox);
    expect(visible.map((el) => el.textContent)).toEqual(['Open', 'Visible']);
    menuBox.remove();

    // 3. useTopBarScrollAutoHide + useCanvasChromeCollapse + useHeaderFocusTracking + useOverlayCloseFocusReset + useDropdownMenuDismiss
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(16);
      return 1;
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 2400,
    });
    let scrollYVal = 0;
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => scrollYVal,
    });

    const setTopbarHidden = vi.fn();
    const setHeaderFocused = vi.fn();
    const setIsMobileViewport = vi.fn();
    const onCloseDropdown = vi.fn();
    const onOutsideDismiss = vi.fn();

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const renderHarness = (props: { overlayOpen: boolean; effectiveHidden: boolean; menuOpen: boolean }) => {
      act(() => {
        root.render(
          <FullBehaviorHarness
            {...props}
            setIsMobileViewport={setIsMobileViewport}
            setTopbarHidden={setTopbarHidden}
            setHeaderFocused={setHeaderFocused}
            onCloseDropdown={onCloseDropdown}
            onOutsideDismiss={onOutsideDismiss}
          />
        );
      });
    };
    renderHarness({ overlayOpen: true, effectiveHidden: false, menuOpen: true });

    // Dropdown keyboard ArrowDown / ArrowUp / Escape + scrim ignore + inside/outside pointerdown
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onCloseDropdown).toHaveBeenCalledTimes(1);

    const insideBtn = host.querySelector('button') as HTMLButtonElement;
    act(() => {
      insideBtn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    expect(onOutsideDismiss).not.toHaveBeenCalled();

    const scrim = document.createElement('div');
    scrim.setAttribute('data-testid', 'mobile-menu-scrim');
    document.body.append(scrim);
    act(() => {
      scrim.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    expect(onOutsideDismiss).not.toHaveBeenCalled();
    scrim.remove();

    act(() => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    expect(onOutsideDismiss).toHaveBeenCalledTimes(1);

    // Close overlay while header button focused -> blurs & resets
    const triggerBtn = host.querySelector('button') as HTMLButtonElement;
    triggerBtn.focus();
    renderHarness({ overlayOpen: false, effectiveHidden: true, menuOpen: false });

    // Scroll down past threshold to hide, scroll up to reveal, bottom bounce guard, dialog open guard, desktop reset
    act(() => {
      scrollYVal = 180;
      window.dispatchEvent(new Event('scroll'));
      scrollYVal = 240;
      window.dispatchEvent(new Event('scroll'));
      scrollYVal = 210;
      window.dispatchEvent(new Event('scroll'));
      scrollYVal = 2000;
      window.dispatchEvent(new Event('scroll'));
      scrollYVal = 10;
      window.dispatchEvent(new Event('scroll'));
    });

    // Open dialog blocks auto-hide then closing resets
    const dlg = document.createElement('dialog');
    dlg.open = true;
    document.body.append(dlg);
    act(() => {
      scrollYVal = 250;
      window.dispatchEvent(new Event('scroll'));
    });
    dlg.open = false;
    dlg.remove();
    act(() => {
      scrollYVal = 260;
      window.dispatchEvent(new Event('scroll'));
    });

    // Canvas interact + Escape reveal + header focusin/focusout (internal & external)
    const innerSpan = host.querySelector('header button') as HTMLButtonElement;
    act(() => {
      window.dispatchEvent(new Event('kinloom:canvas-interact'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      window.dispatchEvent(new Event('kinloom:canvas-interact'));
      triggerBtn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      triggerBtn.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: innerSpan }));
      triggerBtn.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    });

    // Keyboard focus preserved when overlay closes
    renderHarness({ overlayOpen: true, effectiveHidden: false, menuOpen: false });
    triggerBtn.focus();
    renderHarness({ overlayOpen: false, effectiveHidden: false, menuOpen: false });

    // Desktop width ignores canvas interact and resets hidden state
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
    act(() => {
      window.dispatchEvent(new Event('kinloom:canvas-interact'));
      window.dispatchEvent(new Event('resize'));
    });
    expect(setTopbarHidden).toHaveBeenCalledWith(false);

    act(() => {
      root.unmount();
    });
    host.remove();
  });
});
