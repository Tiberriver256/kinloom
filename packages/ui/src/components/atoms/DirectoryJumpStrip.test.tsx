/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectoryJumpStrip, type DirectoryJumpStripItem } from './DirectoryJumpStrip.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];

function mountEl(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return container;
}

function makeRect(top: number, left = 0, width = 100, height = 40): DOMRect {
  return {
    top,
    left,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

function setWindowScroll(scrollY: number, innerHeight = 800, scrollHeight = 2400): void {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: scrollY });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: innerHeight });
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    configurable: true,
    value: scrollHeight,
  });
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  setWindowScroll(0, 768, 0);
  vi.restoreAllMocks();
});

describe('DirectoryJumpStrip shared primitive (#85)', () => {
  it('highlights the first era at scrollY = 0, tracks vertical scroll deterministically without calling scrollIntoView, and restores the first era when scrolling back to top', () => {
    const scrollIntoViewSpy = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoViewSpy;

    const windowScrollToSpy = vi.fn();
    const originalWindowScrollTo = window.scrollTo;
    window.scrollTo = windowScrollToSpy;

    // Run rAF synchronously in test for deterministic scroll-spy assertions.
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });

    setWindowScroll(0, 800, 2600);

    const onSelectLiving = vi.fn();
    const items: DirectoryJumpStripItem[] = [
      { id: 'sec-before-1700', label: 'Before 1700', count: 5 },
      { id: 'sec-1700s', label: '1700s', count: 14 },
      { id: 'sec-1800s', label: '1800–49', count: 12 },
      { id: 'sec-living', label: 'Living', count: 4, onSelect: onSelectLiving },
    ];

    try {
      const container = mountEl(
        <div>
          <DirectoryJumpStrip items={items} ariaLabel="Jump to era" showCounts={true} />
          <section id="sec-before-1700" />
          <section id="sec-1700s" />
          <section id="sec-1800s" />
          <section id="sec-living" />
        </div>
      );

      const nav = container.querySelector('nav[aria-label="Jump to era"]') as HTMLElement;
      expect(nav).not.toBeNull();
      const links = [...container.querySelectorAll<HTMLAnchorElement>('nav a')];
      expect(links).toHaveLength(4);

      const secBefore1700 = container.querySelector('#sec-before-1700') as HTMLElement;
      const sec1700s = container.querySelector('#sec-1700s') as HTMLElement;
      const sec1800s = container.querySelector('#sec-1800s') as HTMLElement;
      const secLiving = container.querySelector('#sec-living') as HTMLElement;

      // Simulate sticky jump strip at bottom=150 (threshold = 174), overflowing horizontally (width 320, scrollWidth 640).
      let navScrollLeft = 0;
      const navScrollToSpy = vi.fn((options?: ScrollToOptions | number) => {
        if (typeof options === 'object' && options !== null && typeof options.left === 'number') {
          navScrollLeft = options.left;
        }
      });
      Object.defineProperty(nav, 'scrollWidth', { configurable: true, value: 640 });
      Object.defineProperty(nav, 'clientWidth', { configurable: true, value: 320 });
      Object.defineProperty(nav, 'scrollLeft', {
        configurable: true,
        get: () => navScrollLeft,
        set: (v: number) => {
          navScrollLeft = v;
        },
      });
      nav.scrollTo = navScrollToSpy as unknown as typeof nav.scrollTo;
      vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(makeRect(102, 0, 320, 48));

      // Place pills horizontally across the 640px strip.
      vi.spyOn(links[0] as HTMLElement, 'getBoundingClientRect').mockImplementation(() =>
        makeRect(102, 8 - navScrollLeft, 130, 44)
      );
      vi.spyOn(links[1] as HTMLElement, 'getBoundingClientRect').mockImplementation(() =>
        makeRect(102, 146 - navScrollLeft, 110, 44)
      );
      vi.spyOn(links[2] as HTMLElement, 'getBoundingClientRect').mockImplementation(() =>
        makeRect(102, 360 - navScrollLeft, 120, 44)
      );
      vi.spyOn(links[3] as HTMLElement, 'getBoundingClientRect').mockImplementation(() =>
        makeRect(102, 500 - navScrollLeft, 110, 44)
      );

      // At scrollY = 0, first section is below the fold/header (~380px): first era MUST be active, never second.
      const sectionTops = {
        before1700: 380,
        s1700s: 920,
        s1800s: 1600,
        living: 2200,
      };
      vi.spyOn(secBefore1700, 'getBoundingClientRect').mockImplementation(() =>
        makeRect(sectionTops.before1700, 0, 360, 500)
      );
      vi.spyOn(sec1700s, 'getBoundingClientRect').mockImplementation(() =>
        makeRect(sectionTops.s1700s, 0, 360, 600)
      );
      vi.spyOn(sec1800s, 'getBoundingClientRect').mockImplementation(() =>
        makeRect(sectionTops.s1800s, 0, 360, 500)
      );
      vi.spyOn(secLiving, 'getBoundingClientRect').mockImplementation(() =>
        makeRect(sectionTops.living, 0, 360, 350)
      );

      expect(links[0]?.getAttribute('aria-current')).toBe('location');
      expect(links[0]?.classList.contains('is-active')).toBe(true);
      expect(links[1]?.getAttribute('aria-current')).toBeNull();
      expect(links[0]?.textContent).toBe('Before 1700 (5)');

      // Scroll slightly (scrollY = 80) while Before 1700 hasn't crossed threshold yet -> still first era.
      setWindowScroll(80, 800, 2600);
      sectionTops.before1700 = 300;
      sectionTops.s1700s = 840;
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(links[0]?.getAttribute('aria-current')).toBe('location');

      // Scroll past 1700s heading (top = 150 <= threshold 174) -> 1700s becomes active.
      setWindowScroll(770, 800, 2600);
      sectionTops.before1700 = -390;
      sectionTops.s1700s = 150;
      sectionTops.s1800s = 830;
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(links[1]?.getAttribute('aria-current')).toBe('location');
      expect(links[0]?.getAttribute('aria-current')).toBeNull();

      // Scroll past 1800-49 heading (pill is off-screen right at left=360) -> horizontally scrolls strip ONLY.
      setWindowScroll(1450, 800, 2600);
      sectionTops.before1700 = -1070;
      sectionTops.s1700s = -530;
      sectionTops.s1800s = 150;
      sectionTops.living = 750;
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(links[2]?.getAttribute('aria-current')).toBe('location');
      expect(navScrollToSpy).toHaveBeenCalledWith({ left: expect.any(Number), behavior: 'auto' });
      expect(navScrollLeft).toBeGreaterThan(0);

      // Scroll all the way to the bottom -> bottom-of-page guard activates Living even if its top > threshold.
      setWindowScroll(1800, 800, 2600);
      sectionTops.living = 400;
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(links[3]?.getAttribute('aria-current')).toBe('location');

      // Scroll all the way back to top (scrollY = 0) -> immediately restores first era (Before 1700).
      setWindowScroll(0, 800, 2600);
      sectionTops.before1700 = 380;
      sectionTops.s1700s = 920;
      sectionTops.s1800s = 1600;
      sectionTops.living = 2200;
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(links[0]?.getAttribute('aria-current')).toBe('location');
      expect(links[1]?.getAttribute('aria-current')).toBeNull();

      // Verify scrollIntoView and window.scrollTo were NEVER called during any scroll-spy update!
      expect(scrollIntoViewSpy).not.toHaveBeenCalled();
      expect(windowScrollToSpy).not.toHaveBeenCalled();
      expect(window.scrollY).toBe(0);

      // Keyboard navigation: ArrowRight, End, Home, ArrowLeft, and unhandled key no-op
      links[0]?.focus();
      act(() => {
        links[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      expect(document.activeElement).toBe(links[0]);
      act(() => {
        links[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
      expect(document.activeElement).toBe(links[1]);
      act(() => {
        links[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      });
      expect(document.activeElement).toBe(links[3]);
      act(() => {
        links[3]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      });
      expect(document.activeElement).toBe(links[0]);
      act(() => {
        links[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      });
      expect(document.activeElement).toBe(links[3]);

      // Click activates immediately, invokes onSelect, and holds lock during programmatic scroll...
      act(() => {
        links[3]?.click();
      });
      expect(links[3]?.getAttribute('aria-current')).toBe('location');
      expect(onSelectLiving).toHaveBeenCalledTimes(1);

      setWindowScroll(770, 800, 2600);
      sectionTops.before1700 = -390;
      sectionTops.s1700s = 150;
      sectionTops.s1800s = 830;
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      // Still locked on Living while click lock is active
      expect(links[3]?.getAttribute('aria-current')).toBe('location');

      // ...but manual user input (wheel / touchstart / pointerdown) immediately cancels the click lock!
      act(() => {
        window.dispatchEvent(new Event('touchstart'));
        window.dispatchEvent(new Event('scroll'));
      });
      expect(links[1]?.getAttribute('aria-current')).toBe('location');
      expect(scrollIntoViewSpy).not.toHaveBeenCalled();
    } finally {
      rafSpy.mockRestore();
      Element.prototype.scrollIntoView = originalScrollIntoView;
      window.scrollTo = originalWindowScrollTo;
    }
  });

  it('falls back to nav.scrollLeft when nav.scrollTo is unavailable, coalesces async rAF frames, handles missing DOM targets, and skips no-op horizontal scrolls', () => {
    const queuedFrames: FrameRequestCallback[] = [];
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        queuedFrames.push(cb);
        return queuedFrames.length;
      });

    setWindowScroll(0, 800, 2000);

    const items: DirectoryJumpStripItem[] = [
      { id: 'sec-a', label: 'A' },
      { id: 'sec-b', label: 'B' },
    ];

    try {
      // Also verify missing DOM targets when scrolled past top guard defaults cleanly to first item.
      setWindowScroll(400, 800, 2000);
      const missingDomContainer = mountEl(
        <DirectoryJumpStrip
          items={[
            { id: 'missing-1', label: 'One' },
            { id: 'missing-2', label: 'Two' },
          ]}
          ariaLabel="Missing targets"
        />
      );
      expect(missingDomContainer.querySelector('a')?.getAttribute('aria-current')).toBe('location');

      setWindowScroll(0, 800, 2000);
      const container = mountEl(
        <div>
          <DirectoryJumpStrip items={items} ariaLabel="Jump to letter" compact={true} showCounts={false} />
          <section id="sec-a" />
          <section id="sec-b" />
        </div>
      );

      const nav = container.querySelector('nav') as HTMLElement;
      const links = [...container.querySelectorAll<HTMLAnchorElement>('nav a')];
      const secA = container.querySelector('#sec-a') as HTMLElement;
      const secB = container.querySelector('#sec-b') as HTMLElement;

      // Remove nav.scrollTo to exercise the direct nav.scrollLeft fallback.
      Object.defineProperty(nav, 'scrollTo', { configurable: true, value: undefined });
      Object.defineProperty(nav, 'scrollWidth', { configurable: true, value: 600 });
      Object.defineProperty(nav, 'clientWidth', { configurable: true, value: 300 });
      let currentScrollLeft = 0;
      const scrollLeftSetter = vi.fn((v: number) => {
        currentScrollLeft = v;
      });
      Object.defineProperty(nav, 'scrollLeft', {
        configurable: true,
        get: () => currentScrollLeft,
        set: scrollLeftSetter,
      });
      // navBottom = 0 exercises DEFAULT_STICKY_THRESHOLD_PX (140).
      vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 300, 0));
      vi.spyOn(links[0] as HTMLElement, 'getBoundingClientRect').mockReturnValue(makeRect(0, 8, 80, 40));
      vi.spyOn(links[1] as HTMLElement, 'getBoundingClientRect').mockReturnValue(makeRect(0, 420, 80, 40));
      vi.spyOn(secA, 'getBoundingClientRect').mockReturnValue(makeRect(-100, 0, 300, 200));
      vi.spyOn(secB, 'getBoundingClientRect').mockReturnValue(makeRect(100, 0, 300, 200));

      // Dispatch two rapid scroll events before rAF flushes -> coalesced to 1 rAF call per mounted strip.
      setWindowScroll(500, 800, 2000);
      const beforeCount = queuedFrames.length;
      act(() => {
        window.dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('scroll'));
      });
      expect(queuedFrames.length - beforeCount).toBe(2);

      act(() => {
        while (queuedFrames.length > 0) {
          queuedFrames.shift()?.(16);
        }
      });
      expect(links[1]?.getAttribute('aria-current')).toBe('location');
      expect(currentScrollLeft).toBeGreaterThan(0);

      // When pill is already clamped at scrollLeft = 0 (left=8 < edgeBuffer=36, targetLeft=0), no-op write is skipped.
      currentScrollLeft = 0;
      scrollLeftSetter.mockClear();
      act(() => {
        links[0]?.click();
      });
      expect(scrollLeftSetter).not.toHaveBeenCalled();

      // Queue one more frame before unmount to exercise cancelAnimationFrame cleanup.
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      cleanups.pop()?.();
      expect(cancelSpy).toHaveBeenCalled();
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it('supports compact A–Z mode without counts, hides when empty, and preserves edge-fade CSS rules', () => {
    const empty = mountEl(<DirectoryJumpStrip items={[]} ariaLabel="Empty strip" />);
    expect(empty.innerHTML).toBe('');

    const single = mountEl(
      <DirectoryJumpStrip items={[{ id: 'only-one', label: 'Only' }]} ariaLabel="Single strip" />
    );
    const onlyLink = single.querySelector('a') as HTMLAnchorElement;
    onlyLink.focus();
    act(() => {
      onlyLink.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(document.activeElement).toBe(onlyLink);

    const container = mountEl(
      <DirectoryJumpStrip
        items={[
          { id: 'sec-a', label: 'A', count: 3, ariaLabel: 'Jump to letter A (3)' },
          { id: 'sec-b', label: 'B', count: 2, ariaLabel: 'Jump to letter B (2)' },
        ]}
        ariaLabel="Jump to surname letter"
        compact={true}
        showCounts={false}
      />
    );
    const nav = container.querySelector('nav');
    expect(nav?.classList.contains('is-az')).toBe(true);
    expect(container.querySelectorAll('a')[0]?.textContent).toBe('A');

    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, 'DirectoryJumpStrip.module.css'), 'utf8');
    expect(css).toContain('scrollbar-width: none;');
    expect(css).toContain('.jump-strip::-webkit-scrollbar');
    expect(css).toContain('@property --jump-fade-end');
    expect(css).toContain('animation-duration: auto, auto;');
    expect(css).toContain('animation-timeline: scroll(self inline);');
    expect(css).toContain('.jump-strip:not([data-overflowing="false"])');
  });

  it('remounts nav on view switch while preserving keyboard focus within the same view, and toggles data-overflowing across resizes (#103)', () => {
    const callbacksByTarget = new Map<Element, ResizeObserverCallback>();
    const disconnectSpy = vi.fn();
    class MockResizeObserver implements ResizeObserver {
      private readonly cb: ResizeObserverCallback;
      private target: Element | null = null;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element): void {
        this.target = target;
        callbacksByTarget.set(target, this.cb);
      }
      unobserve(target: Element): void {
        if (this.target === target) {
          callbacksByTarget.delete(target);
          this.target = null;
        }
      }
      disconnect(): void {
        if (this.target) {
          callbacksByTarget.delete(this.target);
          this.target = null;
        }
        disconnectSpy();
      }
    }

    const originalRO = globalThis.ResizeObserver;
    const originalCss = globalThis.CSS;
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: MockResizeObserver,
    });
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      writable: true,
      value: { supports: () => true },
    });

    const eraItems: DirectoryJumpStripItem[] = [
      { id: 'sec-1700s', label: '1700s', count: 12 },
      { id: 'sec-1800s', label: '1800–49', count: 18 },
    ];
    const azItems: DirectoryJumpStripItem[] = [
      { id: 'sec-b', label: 'B' },
      { id: 'sec-c', label: 'C' },
    ];

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => {
        root.unmount();
      });
      container.remove();
    });

    try {
      act(() => {
        root.render(<DirectoryJumpStrip items={eraItems} ariaLabel="Jump to era" compact={false} />);
      });
      const eraNav = container.querySelector('nav') as HTMLElement;
      expect(eraNav).not.toBeNull();
      act(() => {
        callbacksByTarget.get(eraNav)?.([], {} as ResizeObserver);
      });
      expect(eraNav.dataset['overflowing']).toBe('false');

      let mockScrollWidth = 477;
      let mockClientWidth = 358;
      Object.defineProperty(eraNav, 'scrollWidth', { configurable: true, get: () => mockScrollWidth });
      Object.defineProperty(eraNav, 'clientWidth', { configurable: true, get: () => mockClientWidth });

      act(() => {
        callbacksByTarget.get(eraNav)?.([], {} as ResizeObserver);
      });
      expect(eraNav.dataset['overflowing']).toBe('true');

      // Re-rendering with the same view/items preserves the nav element and active keyboard focus.
      const firstLink = eraNav.querySelector('a') as HTMLAnchorElement;
      firstLink.focus();
      act(() => {
        root.render(<DirectoryJumpStrip items={eraItems} ariaLabel="Jump to era" compact={false} />);
      });
      expect(container.querySelector('nav')).toBe(eraNav);
      expect(document.activeElement).toBe(firstLink);

      // Resizing to desktop clears data-overflowing back to false.
      mockScrollWidth = 1128;
      mockClientWidth = 1128;
      act(() => {
        callbacksByTarget.get(eraNav)?.([], {} as ResizeObserver);
      });
      expect(eraNav.dataset['overflowing']).toBe('false');

      // Switching to A–Z mounts a fresh nav node and disconnects the prior ResizeObserver.
      act(() => {
        root.render(
          <DirectoryJumpStrip
            items={azItems}
            ariaLabel="Jump to surname letter"
            compact={true}
            showCounts={false}
          />
        );
      });
      const azNav = container.querySelector('nav') as HTMLElement;
      expect(azNav).not.toBe(eraNav);
      act(() => {
        callbacksByTarget.get(azNav)?.([], {} as ResizeObserver);
      });
      expect(azNav.dataset['overflowing']).toBe('false');
      expect(disconnectSpy).toHaveBeenCalledTimes(1);

      // Also verify graceful no-op when ResizeObserver is unavailable.
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: undefined,
      });
      act(() => {
        root.render(<DirectoryJumpStrip items={eraItems} ariaLabel="Jump to era" compact={false} />);
      });
      expect(container.querySelector('nav')?.getAttribute('data-overflowing')).toBe('false');
    } finally {
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: originalRO,
      });
      Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        writable: true,
        value: originalCss,
      });
    }
  });
  it('clamps bottom-item jumps to maxScrollY without oscillating when the last section cannot reach viewport top, and toggles data-stuck on sticky scroll', () => {
    const windowScrollToSpy = vi.fn();
    const originalWindowScrollTo = window.scrollTo;
    window.scrollTo = windowScrollToSpy;

    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });

    let nowMs = 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    setWindowScroll(0, 800, 2600);

    const items: DirectoryJumpStripItem[] = [
      { id: 'sec-1700s', label: '1700s', count: 10 },
      { id: 'sec-1800s', label: '1800s', count: 12 },
      { id: 'sec-1900s', label: '1900s', count: 8 },
      { id: 'sec-living', label: 'Living', count: 2 },
    ];

    try {
      const container = mountEl(
        <div>
          <DirectoryJumpStrip items={items} ariaLabel="Jump to era" showCounts={true} />
          <section id="sec-1700s" />
          <section id="sec-1800s" />
          <section id="sec-1900s" />
          <section id="sec-living" />
        </div>
      );

      const sentinel = container.querySelector('.jump-strip-sentinel') as HTMLElement;
      const wrap = container.querySelector('.jump-strip-wrap') as HTMLElement;
      const nav = container.querySelector('nav') as HTMLElement;
      const links = [...container.querySelectorAll<HTMLAnchorElement>('nav a')];
      const sec1700s = container.querySelector('#sec-1700s') as HTMLElement;
      const sec1800s = container.querySelector('#sec-1800s') as HTMLElement;
      const sec1900s = container.querySelector('#sec-1900s') as HTMLElement;
      const secLiving = container.querySelector('#sec-living') as HTMLElement;

      expect(wrap.getAttribute('data-stuck')).toBe('false');

      vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(makeRect(56, 0, 360, 48));
      vi.spyOn(sec1700s, 'getBoundingClientRect').mockReturnValue(makeRect(-1400, 0, 360, 600));
      vi.spyOn(sec1800s, 'getBoundingClientRect').mockReturnValue(makeRect(-800, 0, 360, 600));
      vi.spyOn(sec1900s, 'getBoundingClientRect').mockReturnValue(makeRect(100, 0, 360, 420));
      // At scrollY = 0, last section is at document y = 2320 (so at maxScrollY = 1800, rect.top = 520, below viewport top).
      let livingTop = 2320;
      vi.spyOn(secLiving, 'getBoundingClientRect').mockImplementation(() => makeRect(livingTop, 0, 360, 200));

      let sentinelTop = 180;
      vi.spyOn(sentinel, 'getBoundingClientRect').mockImplementation(() => makeRect(sentinelTop, 0, 360, 0));

      // Clicking the last item clamps scrollTo to maxScrollY (2600 - 800 = 1800) and activates Living.
      act(() => {
        links[3]?.click();
      });
      expect(links[3]?.getAttribute('aria-current')).toBe('location');
      expect(windowScrollToSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          top: 1800,
        })
      );

      // Even after the click lock expires and scroll settles 16px short of scrollHeight (e.g., mobile DPR/bounce),
      // Living remains active without oscillating back to 1900s, and data-stuck becomes true when sentinel passes top.
      nowMs = 3000;
      sentinelTop = -120;
      livingTop = 536;
      setWindowScroll(1784, 800, 2600);
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(links[3]?.getAttribute('aria-current')).toBe('location');
      expect(wrap.getAttribute('data-stuck')).toBe('true');

      // Manual scroll upward releases the bottom pin and restores sticky=false near the top.
      sentinelTop = 180;
      setWindowScroll(0, 800, 2600);
      act(() => {
        window.dispatchEvent(new Event('wheel'));
        window.dispatchEvent(new Event('scroll'));
      });
      expect(links[0]?.getAttribute('aria-current')).toBe('location');
      expect(wrap.getAttribute('data-stuck')).toBe('false');

      const here = dirname(fileURLToPath(import.meta.url));
      const css = readFileSync(resolve(here, 'DirectoryJumpStrip.module.css'), 'utf8');
      expect(css).toContain('transform: translateY(calc(-1 * var(--topbar-height)));');
      expect(css).toContain('.jump-strip-wrap[data-stuck="true"]');
      expect(css).toContain('margin-inline: calc(-1 * var(--directory-inline-bleed, 16px));');
      expect(css).toContain('padding-inline: 0;');
      expect(css).toContain('padding-inline: 8px;');
    } finally {
      nowSpy.mockRestore();
      rafSpy.mockRestore();
      window.scrollTo = originalWindowScrollTo;
    }
  });

  it('converges on scrollend when section layout shifts mid-scroll, releases click-lock on scrollend or return near top, and avoids layout-reflow transitions', () => {
    const windowScrollToSpy = vi.fn();
    const originalWindowScrollTo = window.scrollTo;
    window.scrollTo = windowScrollToSpy;

    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });

    let nowMs = 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    setWindowScroll(0, 800, 3200);

    const items: DirectoryJumpStripItem[] = [
      { id: 'sec-1700s', label: '1700s', count: 10 },
      { id: 'sec-1800s', label: '1800s', count: 12 },
      { id: 'sec-1900s', label: '1900–49', count: 1 },
    ];

    try {
      const container = mountEl(
        <div>
          <DirectoryJumpStrip items={items} ariaLabel="Jump to era" showCounts={true} />
          <section id="sec-1700s" />
          <section id="sec-1800s" />
          <section id="sec-1900s" />
        </div>
      );

      const nav = container.querySelector('nav') as HTMLElement;
      const links = [...container.querySelectorAll<HTMLAnchorElement>('nav a')];
      const sec1700s = container.querySelector('#sec-1700s') as HTMLElement;
      const sec1800s = container.querySelector('#sec-1800s') as HTMLElement;
      const sec1900s = container.querySelector('#sec-1900s') as HTMLElement;

      vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(makeRect(56, 0, 360, 48));
      let top1700 = 200;
      let top1800 = 1200;
      let top1900 = 2400;
      vi.spyOn(sec1700s, 'getBoundingClientRect').mockImplementation(() => makeRect(top1700, 0, 360, 900));
      vi.spyOn(sec1800s, 'getBoundingClientRect').mockImplementation(() => makeRect(top1800, 0, 360, 1000));
      vi.spyOn(sec1900s, 'getBoundingClientRect').mockImplementation(() => makeRect(top1900, 0, 360, 300));

      // Click last era -> initial scrollTo aims at 2400 - 112 = 2288.
      act(() => {
        links[2]?.click();
      });
      expect(windowScrollToSpy).toHaveBeenCalledTimes(1);
      expect(windowScrollToSpy).toHaveBeenLastCalledWith(expect.objectContaining({ top: 2288 }));

      // Simulate content-visibility expansion: scroll settles at 2288, but scrollHeight grew to 4600 and sec-1900s is still at rect.top = 712 (600px past offset 112).
      setWindowScroll(2288, 800, 4600);
      top1900 = 712;
      act(() => {
        window.dispatchEvent(new Event('scrollend'));
      });
      // Convergence check re-scrolls to 2288 + 712 - 112 = 2888 with behavior: 'auto'.
      expect(windowScrollToSpy).toHaveBeenCalledTimes(2);
      expect(windowScrollToSpy).toHaveBeenLastCalledWith({ top: 2888, behavior: 'auto' });

      // Second scrollend lands accurately at rect.top = 112 and releases clickLock immediately (nowMs still 1050 < 1900!).
      nowMs = 1050;
      setWindowScroll(2888, 800, 4600);
      top1900 = 112;
      act(() => {
        window.dispatchEvent(new Event('scrollend'));
      });

      // Scrolling back near top (y = 20) immediately updates active pill to first era even within 900ms!
      nowMs = 1100;
      setWindowScroll(20, 800, 4600);
      top1700 = 180;
      top1800 = 1180;
      top1900 = 2980;
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(links[0]?.getAttribute('aria-current')).toBe('location');
      expect(links[2]?.getAttribute('aria-current')).toBeNull();

      // Verify CSS no longer transitions margin-inline or padding-inline on stick/unstick.
      const here = dirname(fileURLToPath(import.meta.url));
      const css = readFileSync(resolve(here, 'DirectoryJumpStrip.module.css'), 'utf8');
      expect(css).not.toContain('margin-inline 220ms');
      expect(css).not.toContain('padding-inline 220ms');
    } finally {
      nowSpy.mockRestore();
      rafSpy.mockRestore();
      window.scrollTo = originalWindowScrollTo;
    }
  });

  it('uses direction-aware mobile target offsets (<= 1023px) so downward jumps account for auto-hidden topbar and upward jumps preserve revealed topbar, and aligns hairline/A–Z mobile spacing', () => {
    const originalInnerWidth = window.innerWidth;
    const originalWindowScrollTo = window.scrollTo;
    const windowScrollToSpy = vi.fn();
    window.scrollTo = windowScrollToSpy;

    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });

    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      document.documentElement.style.setProperty('--topbar-height', '58px');
      document.documentElement.dataset['topbarHidden'] = 'false';
      setWindowScroll(0, 844, 3200);

      const items: DirectoryJumpStripItem[] = [
        { id: 'sec-1700s', label: '1700s', count: 10 },
        { id: 'sec-1800s', label: '1800s', count: 12 },
        { id: 'sec-1900s', label: '1900s', count: 8 },
      ];

      const container = mountEl(
        <div>
          <DirectoryJumpStrip items={items} ariaLabel="Jump to era" showCounts={true} />
          <section id="sec-1700s" />
          <section id="sec-1800s" />
          <section id="sec-1900s" />
        </div>
      );

      const nav = container.querySelector('nav') as HTMLElement;
      const links = [...container.querySelectorAll<HTMLAnchorElement>('nav a')];
      const sec1700s = container.querySelector('#sec-1700s') as HTMLElement;
      const sec1800s = container.querySelector('#sec-1800s') as HTMLElement;
      const sec1900s = container.querySelector('#sec-1900s') as HTMLElement;

      let navTop = 58;
      vi.spyOn(nav, 'getBoundingClientRect').mockImplementation(() => makeRect(navTop, 0, 390, 44));

      let top1700 = 400;
      let top1800 = 1200;
      let top1900 = 2000;
      vi.spyOn(sec1700s, 'getBoundingClientRect').mockImplementation(() => makeRect(top1700, 0, 390, 700));
      vi.spyOn(sec1800s, 'getBoundingClientRect').mockImplementation(() => makeRect(top1800, 0, 390, 700));
      vi.spyOn(sec1900s, 'getBoundingClientRect').mockImplementation(() => makeRect(top1900, 0, 390, 700));

      // Downward jump past topbar-hide threshold: offset = jumpStripHeight (44) + 12 = 56 -> top = 1200 - 56 = 1144.
      act(() => {
        links[1]?.click();
      });
      expect(windowScrollToSpy).toHaveBeenLastCalledWith(expect.objectContaining({ top: 1144 }));

      // Simulate landing with topbar hidden (nav docked at top=0, bottom=44, threshold=68) and sec-1800s at rect.top=56.
      document.documentElement.dataset['topbarHidden'] = 'true';
      navTop = 0;
      setWindowScroll(1144, 844, 3200);
      top1700 = 400 - 1144;
      top1800 = 56;
      top1900 = 2000 - 1144;
      act(() => {
        window.dispatchEvent(new Event('scrollend'));
        window.dispatchEvent(new Event('scroll'));
      });
      expect(links[1]?.getAttribute('aria-current')).toBe('location');

      // Upward jump to 1700s (docTop = 400): offset = topbarHeight (58) + jumpStripHeight (44) + 12 = 114 -> top = 286.
      act(() => {
        links[0]?.click();
      });
      expect(windowScrollToSpy).toHaveBeenLastCalledWith(expect.objectContaining({ top: 286 }));

      const here = dirname(fileURLToPath(import.meta.url));
      const css = readFileSync(resolve(here, 'DirectoryJumpStrip.module.css'), 'utf8');
      expect(css).toContain('padding-block: 0;');
      expect(css).toContain('margin-bottom: -1px;');
      expect(css).toContain('gap: 0;');
      expect(css).toContain('padding-inline: 4px;');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      document.documentElement.style.removeProperty('--topbar-height');
      delete document.documentElement.dataset['topbarHidden'];
      rafSpy.mockRestore();
      window.scrollTo = originalWindowScrollTo;
    }
  });
});
